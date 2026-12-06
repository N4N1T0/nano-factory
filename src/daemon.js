// Daemon de nano-factory: `start`, `stop` y `run`.
// Procesa issues con `factory-ready` uno a uno, con preflight,
// recuperación de locks huérfanos al arrancar y polling con flag `busy`.

import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { limpiar } from './cleanup.js';
import { preflight, printChecks } from './doctor.js';
import { gh, ghJson, labelActorCanWrite, listByLabel, listReady } from './github.js';
import { ensureLabels } from './labels.js';
import { acquireLock, lockFile, pidAlive, releaseLock } from './lock.js';
import { processIssue } from './pipeline.js';
import { claimIssue, commentIssue, finalizar, publicarPR } from './run.js';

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

export function startDaemon(config, { cwd = process.cwd() } = {}) {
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
  console.log(`Daemon iniciado (PID ${child.pid}). Log: ${LOG_FILE}`);
  return 0;
}

export function stopDaemon({ cwd = process.cwd() } = {}) {
  const file = pidPath(cwd);
  if (!existsSync(file)) {
    console.error('No hay PID de daemon guardado.');
    return 1;
  }
  const pid = Number((readFileSync(file, 'utf8') || '').trim() || '0');
  if (pid && pidAlive(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // mejor esfuerzo
    }
  }
  try {
    unlinkSync(file);
  } catch {
    // mejor esfuerzo
  }
  console.log('Daemon detenido.');
  return 0;
}

export async function runDaemon(config, { cwd = process.cwd() } = {}) {
  ensureLabels(config);
  recuperarHuérfanos(config, cwd);

  let busy = false;
  let ultimaLimpieza = null; // null: nunca; la primera vez que el daemon esté libre

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await procesarUno(config, cwd);
      // Limpieza solo con el daemon libre, como mucho una vez por intervalo.
      const toca =
        config.cleanup.enabled &&
        (ultimaLimpieza === null ||
          Date.now() - ultimaLimpieza >= config.cleanup.interval_minutes * 60 * 1000);
      if (toca) {
        ultimaLimpieza = Date.now();
        try {
          limpiar(config, { cwd });
        } catch (err) {
          console.error(`[limpieza] falló: ${err.message}`);
        }
      }
    } finally {
      busy = false;
    }
  };

  await tick();
  setInterval(tick, config.poll_seconds * 1000);
  // Mantener el proceso vivo indefinidamente.
  return new Promise(() => {});
}

// Arranque: mueve a factory-failed los issues en factory-in-progress
// cuyo lock ya no tiene un proceso vivo. Nunca se devuelven a ready.
function recuperarHuérfanos(config, _cwd) {
  const inProgress = listByLabel(config, config.labels.in_progress);
  for (const issue of inProgress) {
    const number = issue.number;
    const file = lockFile(config.workdir, number);
    let vivo = false;
    if (existsSync(file)) {
      const pid = Number((readFileSync(file, 'utf8') || '').trim() || '0');
      vivo = pid > 0 && pidAlive(pid);
    }
    if (!vivo) {
      gh([
        'issue',
        'edit',
        String(number),
        '--repo',
        config.repo,
        '--remove-label',
        config.labels.in_progress,
        '--add-label',
        config.labels.failed,
      ]);
      commentIssue(
        config,
        number,
        `El issue #${number} estaba en \`${config.labels.in_progress}\` pero la ejecución anterior ya no vive. Se marca como \`${config.labels.failed}\`.`,
      );
    }
  }
}

// Procesa un issue con factory-ready: comprueba permiso, claim, pipeline, finaliza.
async function procesarUno(config, _cwd) {
  const ready = listReady(config);
  if (ready.length === 0) return;

  const issue = ready[0];
  const number = issue.number;

  // ¿Quién puso el label tiene permiso de escritura?
  if (!(await labelActorCanWrite(config.repo, number, config.labels.ready))) {
    gh([
      'issue',
      'edit',
      String(number),
      '--repo',
      config.repo,
      '--remove-label',
      config.labels.ready,
    ]);
    commentIssue(
      config,
      number,
      `El issue #${number} tiene el label \`${config.labels.ready}\` pero quien lo puso no tiene permiso de escritura. Se quita el label.`,
    );
    return;
  }

  // Claim: quita factory-ready, añade factory-in-progress.
  claimIssue(config, number);

  // Bloqueo por PID (se adquiere tras el claim para serializar).
  acquireLock(config.workdir, number);

  try {
    const full = ghJson([
      'issue',
      'view',
      String(number),
      '-R',
      config.repo,
      '--json',
      'number,title,body,state,labels,comments',
    ]);
    const result = await processIssue(config, full);

    if (result.outcome === 'ship') {
      await publicarPR(config, full, result, { force: false });
      return;
    }

    finalizar(config, number, result);
  } finally {
    releaseLock(config.workdir, number);
  }
}
