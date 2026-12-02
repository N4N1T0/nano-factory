// Ejecución de un proceso con salida en vivo, con prefijo `#N [paso]`.
// Soporta timeout (mata el proceso y cuenta como fallo) y un formateador
// opcional por línea (usado por el adaptador claude con stream-json).

import { spawn, spawnSync } from 'node:child_process';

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

    const child = spawn(cmd, args, { cwd, env, shell });
    // Si el proceso termina sin leer la entrada, escribir en ella da EPIPE: no es un fallo del paso.
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);

    const onData = (_stream, name, chunk) => {
      const text = chunk.toString();
      if (name === 'stdout') stdout += text;
      else stderr += text;
      for (const line of text.split(/\r?\n/)) {
        if (line === '') continue;
        const out = prefix ? `${prefix} ${line}` : line;
        if (onLine) onLine(out);
      }
    };

    child.stdout.on('data', (c) => onData(child.stdout, 'stdout', c));
    child.stderr.on('data', (c) => onData(child.stderr, 'stderr', c));

    child.on('error', (err) => {
      killTimer();
      resolve({ code: -1, stdout, stderr, timedOut, error: err });
    });

    child.on('close', (code) => {
      killTimer();
      resolve({ code, stdout, stderr, timedOut });
    });

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        // En Windows, matar la shell no mata a sus hijos y un hijo con el worktree como
        // directorio de trabajo bloquea su borrado: se mata el árbol entero con taskkill.
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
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
        resolve({ code: null, stdout, stderr, timedOut: true });
      }, timeoutMs);
    }
  });
}
