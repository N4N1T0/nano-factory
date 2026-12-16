// Lock with PID, per issue and for the retro. Prevents two runs of the same thing from overlapping.
// Detects orphaned locks (PID no longer alive) and reuses them.

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class LockError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockError';
  }
}

export const RETRO_LOCK = 'retro';

// `number` is an issue number or RETRO_LOCK.
export function lockFile(workdir, number) {
  return join(workdir, 'locks', number === RETRO_LOCK ? 'retro.lock' : `issue-${number}.lock`);
}

// Returns true if the process with that PID is still alive.
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH: no such process. EPERM: it exists but we cannot send it
    // signals (it belongs to another user) -> we treat it as alive.
    return err.code !== 'ESRCH';
  }
}

// Acquires the lock. Throws LockError if another live process holds it.
// If the lock is orphaned, overwrites it. Returns our own PID.
export function acquireLock(workdir, number) {
  const pid = process.pid;
  const file = lockFile(workdir, number);
  mkdirSync(join(workdir, 'locks'), { recursive: true });

  if (existsSync(file)) {
    const old = Number((readFileSync(file, 'utf8') || '').trim() || '0');
    if (old && old !== pid && pidAlive(old)) {
      const held =
        number === RETRO_LOCK ? 'a retro is already running' : `issue ${number} is already locked`;
      throw new LockError(`${held} (PID ${old})`);
    }
  }

  writeFileSync(file, String(pid));
  return pid;
}

// Releases (deletes) the lock. Does not fail if it no longer exists.
export function releaseLock(workdir, number) {
  const file = lockFile(workdir, number);
  if (existsSync(file)) {
    try {
      unlinkSync(file);
    } catch {
      // best effort
    }
  }
}
