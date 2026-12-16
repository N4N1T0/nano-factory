// nano-factory daemon: `start`, `stop` and `run`.
// Processes issues with `factory-ready` one at a time, with preflight,
// recovery of orphaned locks at startup and polling with a `busy` flag.

import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCleanup } from './cleanup.js';
import { preflight, printChecks } from './doctor.js';
import { ghJson, labelActorCanWrite, listByLabel, listReady, transicion } from './github.js';
import { InterruptedError, requestStop, stopRequested } from './interrupt.js';
import { ensureLabels } from './labels.js';
import { issueLock, LockError, lockPid, pidAlive } from './lock.js';
import { pendingExecutions, runRetro } from './retro.js';
import { commentIssue, executeIssue } from './run.js';

const PID_FILE = '.factory/factory.pid';
const LOG_FILE = '.factory/factory.log';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'factory.js');

function pidPath(cwd) {
  return join(cwd, PID_FILE);
}
function logPath(cwd) {
  return join(cwd, LOG_FILE);
}

// An index of the daemons of every clone, so `factory list` finds them; the PID in the repo stays the source of truth.
function registryDir() {
  return join(process.env.FACTORY_HOME || join(homedir(), '.factory'), 'daemons');
}

function savedPid(cwd) {
  try {
    return Number(readFileSync(pidPath(cwd), 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
}

export function startDaemon(config, { cwd = process.cwd() } = {}) {
  const running = savedPid(cwd);
  if (running && pidAlive(running)) {
    console.error(`Daemon already running (PID ${running}). Stop it with: factory stop`);
    return 1;
  }

  const result = preflight(config);
  if (!result.ok) {
    printChecks(result.checks, console.error);
    return 1;
  }
  printChecks(result.checks, console.log);

  mkdirSync(join(cwd, '.factory'), { recursive: true });
  const logFd = openSync(logPath(cwd), 'a');

  const child = spawn(process.execPath, [BIN, 'run'], {
    cwd,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });

  child.unref();
  closeSync(logFd);
  writeFileSync(pidPath(cwd), String(child.pid));
  mkdirSync(registryDir(), { recursive: true });
  writeFileSync(
    join(registryDir(), `${child.pid}.json`),
    JSON.stringify({
      pid: child.pid,
      repo: config.repo,
      cwd,
      startedAt: new Date().toISOString(),
    }),
  );
  console.log(`Daemon started (PID ${child.pid}). Log: ${LOG_FILE}`);
  return 0;
}

export function stopDaemon({ cwd = process.cwd() } = {}) {
  const file = pidPath(cwd);
  if (!existsSync(file)) {
    console.error('No saved daemon PID.');
    return 1;
  }
  const pid = Number((readFileSync(file, 'utf8') || '').trim() || '0');
  if (pid && pidAlive(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // best effort
    }
  }
  try {
    unlinkSync(file);
  } catch {
    // best effort
  }
  if (pid) rmSync(join(registryDir(), `${pid}.json`), { force: true });
  console.log('Daemon stopped.');
  return 0;
}

/** Prints the live daemons of every clone and drops the registry entries of dead ones. */
export function listDaemons() {
  const dir = registryDir();
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  const live = [];
  for (const f of files) {
    let entry;
    try {
      entry = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      entry = null;
    }
    if (entry?.pid > 0 && pidAlive(entry.pid)) live.push(entry);
    else rmSync(join(dir, f), { force: true });
  }
  if (!live.length) {
    console.log('No daemons running.');
    return 0;
  }
  const rows = [
    ['PID', 'REPO', 'UPTIME', 'PATH'],
    ...live.map((d) => [
      String(d.pid),
      String(d.repo ?? '?'),
      uptime(d.startedAt),
      String(d.cwd ?? '?'),
    ]),
  ];
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows) {
    console.log(
      r
        .map((c, i) => (i < 3 ? c.padEnd(widths[i]) : c))
        .join('  ')
        .trimEnd(),
    );
  }
  return 0;
}

function uptime(startedAt) {
  const minutes = Math.floor((Date.now() - Date.parse(startedAt)) / 60000);
  if (!(minutes >= 0)) return '?';
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

// With `limit`, resolves once that many executions have finished; without it, never.
export async function runDaemon(config, { cwd = process.cwd(), limit = Infinity } = {}) {
  ensureLabels(config);
  recuperarHuérfanos(config, cwd);
  console.log(
    `Watching ${config.repo} for issues labelled ${config.labels.ready} every ${config.poll_seconds}s.`,
  );

  let busy = false;
  let current = Promise.resolve(); // the tick in flight
  let ultimaLimpieza = null; // null: never; the first time the daemon is free
  let executions = 0; // issues claimed by this process
  let timer;
  let resolveLimit;
  const limitReached = new Promise((resolve) => {
    resolveLimit = resolve;
  });

  // SIGINT/SIGTERM: kills the running step, lets the issue in flight go back to `factory-ready`
  // (see `executeIssue`) and exits once it has. A second signal exits at once.
  const onSignal = async (signal) => {
    if (stopRequested()) process.exit(1);
    console.log(
      `[daemon] ${signal} received: stopping and returning the issue in flight to ready.`,
    );
    requestStop();
    await current;
    process.exit(0);
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  const tick = async () => {
    if (busy || stopRequested()) return;
    busy = true;
    try {
      const run = procesarUno(config, () => {
        executions++;
      }).then(() => runDueRetro(config, cwd));
      current = run.catch(() => {}); // the error is handled below; the signal only waits
      await run;
      // Cleanup only when the daemon is free, at most once per interval.
      const toca =
        !stopRequested() &&
        config.cleanup.enabled &&
        (ultimaLimpieza === null ||
          Date.now() - ultimaLimpieza >= config.cleanup.interval_minutes * 60 * 1000);
      if (toca) {
        ultimaLimpieza = Date.now();
        try {
          runCleanup(config, { cwd });
        } catch (err) {
          console.error(`[cleanup] failed: ${err.message}`);
        }
      }
    } catch (err) {
      console.error(`[daemon] poll failed, retrying on the next one: ${err.message}`);
    } finally {
      busy = false;
      if (executions >= limit && !stopRequested()) {
        clearInterval(timer);
        console.log(`[daemon] limit of ${limit} reached: exiting.`);
        resolveLimit();
      }
    }
  };

  await tick();
  // The interval keeps the process alive until the limit is reached.
  if (executions < limit) timer = setInterval(tick, config.poll_seconds * 1000);
  return limitReached;
}

// Between issues: runs a retro once `every` executions are pending. A failed one has already
// consumed its batch (see `runRetro`), so it is not retried.
let lastSkip = null; // asked on every poll: a skip is logged once

async function runDueRetro(config, cwd) {
  if (!config.retro.enabled || stopRequested()) return;
  if (pendingExecutions(config, { cwd }).length < config.retro.every) return;
  try {
    await runRetro(config, { cwd });
    lastSkip = null;
  } catch (err) {
    if (err instanceof InterruptedError) {
      console.log('[retro] interrupted: the batch stays pending.');
    } else if (err instanceof LockError) {
      if (err.message !== lastSkip) console.log(`[retro] skipped: ${err.message}`);
      lastSkip = err.message;
    } else {
      throw err;
    }
  }
}

// Startup: moves to factory-failed the issues in factory-in-progress whose lock
// no longer has a live process. They are never returned to ready.
function recuperarHuérfanos(config, _cwd) {
  const inProgress = listByLabel(config, config.labels.in_progress);
  for (const issue of inProgress) {
    const number = issue.number;
    const pid = lockPid(config.workdir, issueLock(number));
    const vivo = pid > 0 && pidAlive(pid);
    if (!vivo) {
      transicion(config, number, {
        remove: [config.labels.in_progress],
        poner: [config.labels.failed],
      });
      commentIssue(
        config,
        number,
        `Issue #${number} was in \`${config.labels.in_progress}\` but the previous run is no longer alive. It is marked as \`${config.labels.failed}\`.`,
      );
    }
  }
}

// Processes an issue with factory-ready: checks permission and delegates the cycle to executeIssue.
async function procesarUno(config, onClaim) {
  const ready = listReady(config);
  if (ready.length === 0) return;

  const issue = ready[0];
  const number = issue.number;

  // Does whoever added the label have write permission?
  if (!(await labelActorCanWrite(config.repo, number, config.labels.ready))) {
    transicion(config, number, { remove: [config.labels.ready] });
    commentIssue(
      config,
      number,
      `Issue #${number} has the label \`${config.labels.ready}\` but whoever added it does not have write permission. The label is removed.`,
    );
    return;
  }

  const full = ghJson([
    'issue',
    'view',
    String(number),
    '-R',
    config.repo,
    '--json',
    'number,title,body,state,labels,comments',
  ]);
  await executeIssue(config, full, { onClaim });
}
