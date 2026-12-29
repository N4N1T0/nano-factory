// Runs a process with live output, with prefix `#N [step]`.
// Supports a timeout (kills the process and counts as a failure) and an optional
// per-line formatter (used by the claude adapter with stream-json).

import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { registerKiller } from './interrupt.js';

export class StepTimeoutError extends Error {
  constructor(step) {
    super(`step "${step}" timed out`);
    this.name = 'StepTimeoutError';
    this.step = step;
  }
}

// The variables `gh` reads a token from. Everything launched here (agents, `setup`, commands) runs
// code that an execution can write, so it does not get them; the factory's own `gh` calls do.
// Case-insensitive, as the environment is on Windows.
const GH_TOKEN_VARS = /^(GH|GITHUB)(_ENTERPRISE)?_TOKEN$/i;

function withoutGhTokens(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !GH_TOKEN_VARS.test(name)));
}

// Runs `cmd` with `args` and emits each line of output (stdout and stderr)
// with the given prefix. Returns { code, stdout, stderr, timedOut }.
// If `timeoutMs` runs out, kills the process and sets timedOut = true.
// If `stdin` is passed, it is written to standard input and closed (it is always closed,
// so that a process that reads the input does not wait forever). With `shell: true`,
// `cmd` is a command line run by the system shell.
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
    let settled = false; // a timeout or a stop already resolved the promise

    const killTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    // On POSIX, the child leads its own process group so that the timeout also kills
    // its grandchildren (with shell, the shell and the command). On Windows, taskkill /T is used.
    const child = spawn(cmd, args, {
      cwd,
      env: withoutGhTokens(env),
      shell,
      detached: process.platform !== 'win32',
    });
    // If the process ends without reading its input, writing to it gives EPIPE: that is not a step failure.
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);

    // A chunk may cut a line (or a UTF-8 character) in half: the remainder is kept
    // until the end of line arrives, and flushed when the process closes.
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
      unregister();
      killTimer();
      flush();
      resolve({ code: -1, stdout, stderr, timedOut, error: err });
    });

    child.on('close', (code) => {
      unregister();
      killTimer();
      flush();
      resolve({ code, stdout, stderr, timedOut });
    });

    // Kills the child and everything it started. Used by the timeout and by a stop request.
    const killTree = () => {
      // On Windows, killing the shell does not kill its children, and a child with the
      // worktree as working directory blocks its deletion: the whole tree is killed with taskkill.
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else if (child.pid) {
        // Process group (see spawn): a negative PID kills the leader and all its children.
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // the group no longer exists
        }
      }
      try {
        child.kill('SIGKILL');
      } catch {
        // best effort
      }
      // With shell, killing the shell does not kill its children, which may keep the pipes
      // open: they are closed here so the process does not wait for an orphaned child.
      // 'close' is not awaited: the step is already over.
      child.stdout.destroy();
      child.stderr.destroy();
      flush();
    };

    const unregister = registerKiller(() => {
      if (settled) return;
      settled = true;
      killTimer();
      killTree();
      unregister();
      resolve({ code: null, stdout, stderr, timedOut: false, interrupted: true });
    });

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        settled = true;
        unregister();
        killTree();
        resolve({ code: null, stdout, stderr, timedOut: true });
      }, timeoutMs);
    }
  });
}
