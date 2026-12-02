// Bloqueo por issue con PID. Evita que dos ejecuciones de un mismo issue
// se solapen. Detecta locks huérfanos (PID ya no vivo) y los reutiliza.

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class LockError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockError';
  }
}

export function lockFile(workdir, number) {
  return join(workdir, 'locks', `issue-${number}.lock`);
}

// Devuelve true si el proceso con ese PID sigue vivo.
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH: no existe tal proceso. EPERM: existe pero no podemos enviarle
    // señales (pertenece a otro usuario) -> lo tratamos como vivo.
    return err.code !== 'ESRCH';
  }
}

// Adquiere el bloqueo para el issue. Lanza LockError si otro proceso vivo lo
// tiene. Si el lock es huérfano, lo sobrescribe. Devuelve el PID propio.
export function acquireLock(workdir, number) {
  const pid = process.pid;
  const file = lockFile(workdir, number);
  mkdirSync(join(workdir, 'locks'), { recursive: true });

  if (existsSync(file)) {
    const old = Number((readFileSync(file, 'utf8') || '').trim() || '0');
    if (old && old !== pid && pidAlive(old)) {
      throw new LockError(`el issue ${number} ya está bloqueado (PID ${old})`);
    }
  }

  writeFileSync(file, String(pid));
  return pid;
}

// Libera (borra) el bloqueo del issue. No falla si ya no existe.
export function releaseLock(workdir, number) {
  const file = lockFile(workdir, number);
  if (existsSync(file)) {
    try {
      unlinkSync(file);
    } catch {
      // mejor esfuerzo
    }
  }
}
