// Pipeline de un issue: worktree, setup, bucle de pasos con on_fail,
// context.md, variables FACTORY_* y finalización (factory-review / factory-failed).
// Los pasos `command` se ejecutan en la shell del sistema. Los pasos `agent`
// se lanzan a través del adaptador del harness (spawn sin shell).

import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { resolve } from 'node:path';
import {
  aplicarAlcance,
  escribirContexto,
  leerArtefactoOLog,
  leerVeredicto,
} from './artefactos.js';
import { binCommand } from './bin.js';
import { createWorktree, git, removeWorktree, snapshotTree } from './git.js';
import { harness } from './harnesses/index.js';
import { branchFor, prContext, resolveReviewers } from './pr.js';
import { spawnStream } from './stream.js';

export class PipelineError extends Error {
  constructor(message, { log, keepWorktree = true } = {}) {
    super(message);
    this.name = 'PipelineError';
    this.log = log ?? '';
    this.keepWorktree = keepWorktree ?? true;
  }
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: se buscan justo esos caracteres
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

// El reason lo escribe un agente que lee el issue: sin esto podría reescribir la terminal
// o meter varias líneas en el resumen y el comentario.
function oneLine(text) {
  return text.split('\n')[0].replace(CONTROL_CHARS, '');
}

// El volcado es de depuración: si el disco falla, el paso sigue sin él (null).
function openStreamDump(execDir, stepName) {
  try {
    mkdirSync(joinPath(execDir, 'stream'), { recursive: true });
    return openSync(joinPath(execDir, 'stream', `${stepName}.jsonl`), 'w');
  } catch {
    return null;
  }
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace(/T/, '-').slice(0, 19); // 2026-12-02-12-00-00
}

// Directorio del worktree del issue.
export function worktreeDirPath(workdir, number) {
  return resolve(workdir, `issue-${number}`);
}

// Directorio de ejecución: .factory/work/executions/<N>/<timestamp>.
export function execDirPath(workdir, number) {
  return resolve(workdir, 'executions', String(number), timestamp());
}

function joinPath(...parts) {
  return resolve(...parts);
}

function runShellCommand(command, { cwd, env, timeoutMs }) {
  const r = spawnSync(command, [], {
    shell: true,
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    code: r.status === null ? -1 : r.status,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    timedOut: r.status === null && !!r.signal,
    signal: r.signal,
  };
}

function runCommandStep(step, { worktree: wd, execDir, env }) {
  const lines = [];
  for (const command of step.command) {
    const r = runShellCommand(command, {
      cwd: wd,
      env,
      timeoutMs: step.timeout_minutes * 60 * 1000,
    });
    lines.push(`$ ${command}`);
    if (r.stdout) lines.push(r.stdout);
    if (r.stderr) lines.push(`[stderr]\n${r.stderr}`);
    if (r.code !== 0) {
      lines.push(`código de salida: ${r.code}`);
      const log = lines.join('\n');
      writeFileSync(joinPath(execDir, `${step.name}.log`), `${log}\n`);
      const shown = command.split('\n')[0];
      const reason = r.timedOut
        ? `"${shown}" superó el tiempo de espera`
        : `"${shown}" salió con código ${r.code}`;
      return { verdict: 'fail', log, reason, timedOut: r.timedOut };
    }
  }
  // Si el paso pasa, se borra cualquier .log previo del mismo paso.
  const logFile = joinPath(execDir, `${step.name}.log`);
  if (existsSync(logFile)) {
    try {
      unlinkSync(logFile);
    } catch {
      // mejor esfuerzo
    }
  }
  return { verdict: 'pass', log: '' };
}

async function runAgentStep(
  step,
  { worktree: wd, execDir, env, harnessName, harnessCommand, number, baselineTree },
) {
  const adapter = harness(harnessName);
  if (!adapter?.command) {
    return {
      verdict: 'fail',
      log: `no hay comando de agente para el harness "${harnessName ?? 'claude'}"`,
    };
  }

  // Captura el estado del worktree antes del paso para detectar ediciones no autorizadas.
  const statusBefore = git(['status', '--porcelain'], { cwd: wd }).stdout;

  // El archivo del agente vive en la carpeta del harness dentro del worktree.
  const agentesDir = adapter.dirs?.agents;
  let launch;
  try {
    launch = adapter.command({
      agentName: step.agent,
      agentFile: agentesDir ? joinPath(wd, agentesDir, `${step.agent}.md`) : null,
      promptFile: joinPath(execDir, 'context.md'),
      permissionsFile: adapter.permissions ? joinPath(wd, adapter.permissions) : null,
      template: harnessCommand,
    });
  } catch (err) {
    return { verdict: 'fail', log: err.message };
  }

  // Un comando con shell (custom) se ejecuta tal cual; los demás resuelven su binario
  // (FACTORY_<NOMBRE>_BIN sustituye el binario en los tests).
  const resolved = launch.shell ? launch : binCommand(launch.cmd, launch.args);

  const prefix = `#${number} [${step.name}]`;
  let raw = openStreamDump(execDir, step.name);
  let r;
  try {
    r = await spawnStream({
      cmd: resolved.cmd,
      args: resolved.args,
      stdin: launch.stdin,
      shell: launch.shell === true,
      cwd: wd,
      env,
      timeoutMs: step.timeout_minutes * 60 * 1000,
      onLine: (line) => {
        if (raw !== null) {
          try {
            writeSync(raw, `${line}\n`);
          } catch {
            closeSync(raw);
            raw = null;
          }
        }
        const formatted = adapter.formatLine ? adapter.formatLine(line) : line;
        if (formatted === null) return; // el formateador oculta la línea
        process.stdout.write(`${prefix} ${formatted}\n`);
      },
    });
  } finally {
    if (raw !== null) closeSync(raw);
  }

  if (r.timedOut) {
    return {
      verdict: 'fail',
      log: `el paso "${step.name}" superó el tiempo de espera`,
      timedOut: true,
    };
  }
  if (r.code !== 0) {
    return { verdict: 'fail', log: `el agente salió con código ${r.code}\n${r.stderr || ''}` };
  }

  if (step.read_only) {
    const statusAfter = git(['status', '--porcelain'], { cwd: wd }).stdout;
    if (statusAfter !== statusBefore) {
      return {
        verdict: 'fail',
        log: `el paso "${step.name}" modificó el worktree.`,
      };
    }
  }

  const verdict = leerVeredicto(execDir, step.name);
  if (verdict === null) {
    return { verdict: 'fail', log: `el paso "${step.name}" no escribió "${step.name}.json"` };
  }
  if (step.scope && verdict.verdict === 'pass') {
    const alcance = { paso: step.name, desde: step.scope, dir: wd, baselineTree, prefix };
    return aplicarAlcance(execDir, alcance) ?? verdict;
  }
  return verdict;
}

export async function processIssue(config, issue, { force } = {}) {
  const workdir = resolve(config.workdir);
  const number = issue.number;
  const wtd = worktreeDirPath(workdir, number);
  const execDir = execDirPath(workdir, number);
  mkdirSync(execDir, { recursive: true });

  const env = {
    ...process.env,
    FACTORY_ISSUE: String(number),
    FACTORY_RUN_DIR: execDir,
    FACTORY_BRANCH: branchFor(number),
    FACTORY_PROMPT_FILE: joinPath(execDir, 'context.md'),
  };

  // 1. Worktree (limpiar si --force).
  if (force) removeWorktree(wtd, branchFor(number));

  const fetch = git(['fetch', 'origin', config.base]);
  if (fetch.code !== 0) {
    throw new PipelineError(`no se pudo hacer fetch de origin/${config.base}`, {
      log: fetch.stderr,
    });
  }

  const wt = createWorktree(wtd, branchFor(number), `origin/${config.base}`);
  if (wt.code !== 0) {
    throw new PipelineError(`no se pudo crear el worktree para el issue ${number}`, {
      log: wt.stderr,
    });
  }

  // 2. Setup.
  const setupLog = [];
  for (const command of config.pipeline.setup) {
    const r = runShellCommand(command, {
      cwd: wtd,
      env,
      timeoutMs: config.pipeline.step_timeout_minutes * 60 * 1000,
    });
    if (r.stdout) setupLog.push(`$ ${command}\n${r.stdout}`);
    if (r.stderr) setupLog.push(`$ ${command}\n[stderr]\n${r.stderr}`);
    if (r.code !== 0) {
      return {
        outcome: 'failed',
        log: setupLog.join('\n'),
        worktreeDir: wtd,
        execDir,
        keepWorktree: true,
      };
    }
  }

  const baselineTree = snapshotTree(wtd);

  // 3. Bucle de pasos.
  const steps = config.pipeline.steps;
  const maxIterations = config.pipeline.max_iterations;
  let stepIndex = 0;
  let loopBacks = 0; // vueltas on_fail contadas por issue, no por paso

  while (stepIndex < steps.length) {
    const step = steps[stepIndex];

    const prBlock = step.pr
      ? prContext(config, issue, resolveReviewers(config, { base: config.base }))
      : null;
    escribirContexto(execDir, issue, step, config.base, prBlock);

    const prefix = `#${number} [${step.name}]`;
    process.stdout.write(`${prefix} inicio\n`);
    let result;
    if (step.type === 'command') {
      result = runCommandStep(step, { worktree: wtd, execDir, env });
    } else {
      result = await runAgentStep(step, {
        worktree: wtd,
        execDir,
        env,
        harnessName: config.harness,
        harnessCommand: config.harness_command,
        number,
        baselineTree,
      });
    }
    const reason = oneLine(result.reason ?? result.log ?? '');
    process.stdout.write(`${prefix} ${result.verdict}${reason ? `: ${reason}` : ''}\n`);

    if (result.verdict === 'pass') {
      stepIndex++;
      continue;
    }

    if (result.verdict === 'needs_info') {
      if (step.needs_info) {
        return {
          outcome: 'needs_info',
          log: `el paso "${step.name}" solicitó más información (needs_info)${result.reason ? `: ${oneLine(result.reason)}` : ''}`,
          worktreeDir: wtd,
          execDir,
          keepWorktree: true,
        };
      }
    }

    // Fallo (o needs_info en un paso sin `needs_info` → se trata como fallo).
    if (step.on_fail) {
      if (loopBacks >= maxIterations) {
        const artefact = leerArtefactoOLog(execDir, step.name);
        return {
          outcome: 'failed',
          log: artefact
            ? `se agotaron las vueltas (max_iterations: ${maxIterations})\n\n${artefact}`
            : `se agotaron las vueltas (max_iterations: ${maxIterations})`,
          worktreeDir: wtd,
          execDir,
          keepWorktree: true,
        };
      }
      loopBacks++;
      stepIndex = steps.findIndex((s) => s.name === step.on_fail);
      continue;
    }

    return {
      outcome: 'failed',
      log:
        result.log || (result.reason && oneLine(result.reason)) || `el paso "${step.name}" falló`,
      worktreeDir: wtd,
      execDir,
      keepWorktree: true,
      timedOut: result.timedOut,
    };
  }

  // Todos los pasos pasaron.
  if (!steps.some((s) => s.pr)) {
    removeWorktree(wtd);
    return { outcome: 'review', worktreeDir: wtd, execDir, keepWorktree: false };
  }
  return { outcome: 'ship', worktreeDir: wtd, execDir, keepWorktree: false };
}
