// Stop request of the daemon (SIGINT/SIGTERM): kills the step in flight and lets the cycle of the
// issue in progress return it to a clean, retryable state (see `executeIssue` in run.js).

export class InterruptedError extends Error {
  constructor() {
    super('interrupted by a stop signal');
    this.name = 'InterruptedError';
  }
}

let stopping = false;
const killers = new Set(); // one function per running child process

export function stopRequested() {
  return stopping;
}

// Throws if a stop was requested: the pipeline calls it between steps.
export function throwIfStopping() {
  if (stopping) throw new InterruptedError();
}

// Registers the way to kill a running child; returns the function that unregisters it.
export function registerKiller(kill) {
  killers.add(kill);
  return () => killers.delete(kill);
}

// A wait that a stop request cuts short.
export function sleep(ms) {
  throwIfStopping();
  return new Promise((resolve, reject) => {
    const unregister = registerKiller(() => {
      clearTimeout(timer);
      unregister();
      reject(new InterruptedError());
    });
    const timer = setTimeout(() => {
      unregister();
      resolve();
    }, ms);
  });
}

// Marks the stop and kills every running child.
export function requestStop() {
  stopping = true;
  for (const kill of [...killers]) kill();
}
