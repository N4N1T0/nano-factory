// Ejecución de un proceso con salida en vivo, con prefijo `#N [paso]`.
// Soporta timeout (mata el proceso y cuenta como fallo) y un formateador
// opcional por línea (usado por el adaptador claude con stream-json).

import { spawn } from 'node:child_process';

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
// Si se pasa `stdin`, se escribe en la entrada estándar y se cierra.
export function spawnStream({ cmd, args = [], cwd, env, prefix, timeoutMs, onLine, stdin }) {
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

    const child = spawn(cmd, args, { cwd, env, encoding: 'utf8', input: stdin });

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
        try {
          child.kill('SIGKILL');
        } catch {
          // mejor esfuerzo
        }
      }, timeoutMs);
    }
  });
}
