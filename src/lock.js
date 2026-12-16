// Lock with PID, per issue and for the retro. Prevents two runs of the same thing from overlapping.
// Detects orphaned locks (PID no longer alive) and reuses them.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class LockError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockError';
  }
}

// A lock is { name, held }: its file name and what to say when another process holds it.
export const RETRO_LOCK = { name: 'retro', held: 'a retro is already running' };

export const issueLock = (number) => ({
  name: `issue-${number}`,
  held: `issue ${number} is already locked`,
});

export function lockFile(workdir, { name }) {
  return join(workdir, 'locks', `${name}.lock`);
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

// PID written in a lock file; 0 if there is none.
export function lockPid(workdir, lock) {
  try {
    return Number(readFileSync(lockFile(workdir, lock), 'utf8').trim()) || 0;
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
}

// Acquires the lock. Throws LockError if another live process holds it.
// If the lock is orphaned, takes it over. Returns our own PID.
export function acquireLock(workdir, lock) {
  const pid = process.pid;
  const file = lockFile(workdir, lock);
  mkdirSync(join(workdir, 'locks'), { recursive: true });

  for (;;) {
    try {
      writeFileSync(file, String(pid), { flag: 'wx' }); // atomic: only one process creates it
      return pid;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const old = lockPid(workdir, lock);
    if (old === pid) return pid;
    if (old && pidAlive(old)) throw new LockError(`${lock.held} (PID ${old})`);
    rmSync(file, { force: true });
  }
}

// Releases (deletes) the lock. Does not fail if it no longer exists.
export function releaseLock(workdir, lock) {
  try {
    rmSync(lockFile(workdir, lock), { force: true });
  } catch {
    // best effort
  }
}
