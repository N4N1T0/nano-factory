// Ejecución de un proceso con salida en vivo, con prefijo `#N [paso]`.
// Soporta timeout (mata el proceso y cuenta como fallo) y un formateador
// opcional por línea (usado por el adaptador claude con stream-json).

import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export class StepTimeoutError extends Error {
  constructor(step) {
    super(`el paso "${step}" superó el tiempo de espera`);
    this.name = 'StepTimeoutError';
    this.step = step;
  }
}

// Ejecuta `cmd` con `args` y emite cada línea de salida (stdout y stderr)
// con el prefijo dado. Devuelve { code, stdout, stderr, timedOut }.
// Si `timeoutMs` se agota, mata el proceso y timedOut = true.
// Si se pasa `stdin`, se escribe en la entrada estándar y se cierra (siempre se cierra,
// para que un proceso que lea la entrada no se quede esperando). Con `shell: true`,
// `cmd` es una línea de comando que ejecuta la shell del sistema.
export function spawnStream({
  cmd,
  args = [],
  cwd,
  env,
  prefix,
  timeoutMs,
  onLine,
  stdin,
  shell = false,
}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer = null;

    const killTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    // En POSIX, el hijo lidera su propio grupo de procesos para que el timeout mate también a
    // sus nietos (con shell, la shell y el comando). En Windows se usa taskkill /T.
    const child = spawn(cmd, args, { cwd, env, shell, detached: process.platform !== 'win32' });
    // Si el proceso termina sin leer la entrada, escribir en ella da EPIPE: no es un fallo del paso.
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);

    // Un chunk puede cortar una línea (o un carácter UTF-8) por la mitad: se guarda
    // el resto hasta que llegue el fin de línea, y se vacía al cerrar el proceso.
    const pending = { stdout: '', stderr: '' };
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };

    const emit = (line) => {
      if (line === '') return;
      if (onLine) onLine(prefix ? `${prefix} ${line}` : line);
    };

    const onData = (name, chunk) => {
      const text = decoders[name].write(chunk);
      if (name === 'stdout') stdout += text;
      else stderr += text;
      const parts = (pending[name] + text).split(/\r?\n/);
      pending[name] = parts.pop();
      for (const line of parts) emit(line);
    };

    const flush = () => {
      for (const name of ['stdout', 'stderr']) {
        const rest = pending[name] + decoders[name].end();
        pending[name] = '';
        emit(rest);
      }
    };

    child.stdout.on('data', (c) => onData('stdout', c));
    child.stderr.on('data', (c) => onData('stderr', c));

    child.on('error', (err) => {
      killTimer();
      flush();
      resolve({ code: -1, stdout, stderr, timedOut, error: err });
    });

    child.on('close', (code) => {
      killTimer();
      flush();
      resolve({ code, stdout, stderr, timedOut });
    });

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        // En Windows, matar la shell no mata a sus hijos y un hijo con el worktree como
        // directorio de trabajo bloquea su borrado: se mata el árbol entero con taskkill.
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else if (child.pid) {
          // Grupo de procesos (ver spawn): un PID negativo mata al líder y a todos sus hijos.
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            // el grupo ya no existe
          }
        }
        try {
          child.kill('SIGKILL');
        } catch {
          // mejor esfuerzo
        }
        // Con shell, matar la shell no mata a sus hijos, que pueden seguir con las tuberías
        // abiertas: se cierran aquí para que el proceso no espere a un hijo huérfano, no se
        // espera a 'close' y el paso cuenta como fallo ya.
        child.stdout.destroy();
        child.stderr.destroy();
        flush();
        resolve({ code: null, stdout, stderr, timedOut: true });
      }, timeoutMs);
    }
  });
}
