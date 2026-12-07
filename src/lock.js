// Per-issue lock with PID. Prevents two runs of the same issue from overlapping.
// Detects orphaned locks (PID no longer alive) and reuses them.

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

// Acquires the lock for the issue. Throws LockError if another live process holds it.
// If the lock is orphaned, overwrites it. Returns our own PID.
export function acquireLock(workdir, number) {
  const pid = process.pid;
  const file = lockFile(workdir, number);
  mkdirSync(join(workdir, 'locks'), { recursive: true });

  if (existsSync(file)) {
    const old = Number((readFileSync(file, 'utf8') || '').trim() || '0');
    if (old && old !== pid && pidAlive(old)) {
      throw new LockError(`issue ${number} is already locked (PID ${old})`);
    }
  }

  writeFileSync(file, String(pid));
  return pid;
}

// Releases (deletes) the issue's lock. Does not fail if it no longer exists.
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
