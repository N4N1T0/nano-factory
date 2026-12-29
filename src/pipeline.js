// Pipeline of an issue: worktree, setup, step loop with on_fail,
// context.md, FACTORY_* variables and finalization (factory-review / factory-failed).
// `command` steps run in the system shell. `agent` steps are launched through the
// harness adapter (spawn without a shell).

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import {
  applyScope,
  readArtifactOrLog,
  readVerdict,
  writeContext,
  writeDiff,
} from './artifacts.js';
import { binCommand } from './bin.js';
import { createWorktree, git, removeWorktree, snapshotTree } from './git.js';
import { harness } from './harnesses/index.js';
import { InterruptedError, sleep, throwIfStopping } from './interrupt.js';
import { say } from './log.js';
import { branchFor, prContext, resolveReviewers } from './pr.js';
import { spawnStream } from './stream.js';
import { appendUsage, NO_USAGE, usagePath } from './usage.js';

const NO_DIFF = 'no diff available';
const VERDICTS = ['pass', 'fail', 'needs_info'];

// Re-attempts of a `read_only` step that broke without a verdict (handoff §2). Only those steps:
// one that changes the worktree would be run again on a half edited tree.
const MAX_REATTEMPTS = 2;
const REATTEMPT_WAIT_MS = 30_000;

// FACTORY_REATTEMPT_WAIT_MS shortens the wait, so that the tests do not sleep.
function reattemptWaitMs() {
  const ms = Number(process.env.FACTORY_REATTEMPT_WAIT_MS || REATTEMPT_WAIT_MS);
  return ms >= 0 ? ms : REATTEMPT_WAIT_MS;
}

export class PipelineError extends Error {
  constructor(message, { log, keepWorktree = true } = {}) {
    super(message);
    this.name = 'PipelineError';
    this.log = log ?? '';
    this.keepWorktree = keepWorktree ?? true;
  }
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: those exact characters are what we match
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

// The reason is written by an agent that reads the issue: without this it could rewrite
// the terminal or put several lines into the summary and the comment.
export function oneLine(text) {
  return text.split('\n')[0].replace(CONTROL_CHARS, '');
}

// Entries of a directory on one line, subfolders with a trailing slash.
function listDir(dir) {
  try {
    const names = readdirSync(dir, { withFileTypes: true }).map((e) =>
      e.isDirectory() ? `${e.name}/` : e.name,
    );
    return oneLine(names.sort().join(', ')) || 'nothing';
  } catch (err) {
    return `unreadable, ${err.code}`;
  }
}

// Where an agent writes its artifacts if it joins its cwd to the run directory's path relative to
// the repo root (issue #133).
const strayDir = (worktree, execDir) => joinPath(worktree, relative(process.cwd(), execDir));

// An attempt never reads the verdict of an earlier one.
function removeVerdict({ worktree, execDir, step }) {
  for (const dir of [execDir, strayDir(worktree, execDir)]) {
    rmSync(joinPath(dir, `${step}.json`), { force: true });
  }
}

// Only when the verdict is missing from the run directory, its files are moved there; an existing
// file is never overwritten.
function recoverArtifacts({ worktree, execDir, step, prefix, number }) {
  const json = `${step}.json`;
  if (existsSync(joinPath(execDir, json))) return;
  const stray = strayDir(worktree, execDir);
  if (!existsSync(joinPath(stray, json))) return;
  const moved = [];
  for (const entry of readdirSync(stray, { withFileTypes: true })) {
    const target = joinPath(execDir, entry.name);
    if (!entry.isFile() || existsSync(target)) continue;
    renameSync(joinPath(stray, entry.name), target);
    moved.push(entry.name);
  }
  say(
    number,
    `${prefix} warning: artifacts written inside the worktree, moved to the run directory: ${oneLine(moved.sort().join(', '))}`,
  );
}

// The dump is for debugging: if the disk fails, the step carries on without it (null).
function openStreamDump(execDir, stepName) {
  try {
    mkdirSync(joinPath(execDir, 'stream'), { recursive: true });
    return openSync(joinPath(execDir, 'stream', `${stepName}.jsonl`), 'w');
  } catch {
    return null;
  }
}

// Usage is for the operator: if it cannot be written, the step carries on without it.
function recordUsage(execDir, record, prefix, number) {
  try {
    appendUsage(execDir, record);
  } catch (err) {
    say(number, `${prefix} usage not recorded in ${usagePath(execDir)}: ${err.message}`);
  }
}

export function timestamp() {
  // 2026-12-02-12-00-00-000: milliseconds, so that two runs never share a directory.
  return new Date().toISOString().replace(/[:.]/g, '-').replace(/T/, '-').slice(0, 23);
}

// Directory of the issue's worktree.
export function worktreeDirPath(workdir, number) {
  return resolve(workdir, `issue-${number}`);
}

// Execution directory: .factory/work/executions/<N>/<timestamp>.
export function execDirPath(workdir, number) {
  return resolve(workdir, 'executions', String(number), timestamp());
}

function joinPath(...parts) {
  return resolve(...parts);
}

// Async (not spawnSync) so that a stop signal can kill the command while it runs.
async function runShellCommand(command, { cwd, env, timeoutMs }) {
  const r = await spawnStream({ cmd: command, shell: true, cwd, env, timeoutMs });
  if (r.interrupted) throw new InterruptedError();
  return {
    code: r.code === null ? -1 : r.code,
    stdout: r.stdout,
    stderr: r.stderr,
    timedOut: r.timedOut,
  };
}

async function runCommandStep(step, { worktree: wd, execDir, env }) {
  const lines = [];
  for (const command of step.command) {
    const r = await runShellCommand(command, {
      cwd: wd,
      env,
      timeoutMs: step.timeout_minutes * 60 * 1000,
    });
    lines.push(`$ ${command}`);
    if (r.stdout) lines.push(r.stdout);
    if (r.stderr) lines.push(`[stderr]\n${r.stderr}`);
    if (r.code !== 0) {
      lines.push(`exit code: ${r.code}`);
      const log = lines.join('\n');
      writeFileSync(joinPath(execDir, `${step.name}.log`), `${log}\n`);
      const shown = command.split('\n')[0];
      const reason = r.timedOut ? `"${shown}" timed out` : `"${shown}" exited with code ${r.code}`;
      return { verdict: 'fail', log, reason, timedOut: r.timedOut, exitCode: r.code };
    }
  }
  // If the step passes, any previous .log of the same step is deleted.
  const logFile = joinPath(execDir, `${step.name}.log`);
  if (existsSync(logFile)) {
    try {
      unlinkSync(logFile);
    } catch {
      // mejor esfuerzo
    }
  }
  return { verdict: 'pass', log: '', exitCode: 0 };
}

// Launches an agent through the harness adapter in `worktree`, with context.md of `execDir` as
// prompt, and streams its output. Returns null if it ran to the end, or the failed verdict.
// Shared by the pipeline steps and the retro.
export async function launchAgent({
  step,
  agent,
  worktree: wd,
  execDir,
  env,
  harnessName,
  harnessCommand,
  timeoutMs,
  verbose,
  report,
  emit,
}) {
  const adapter = harness(harnessName);
  if (!adapter?.command) {
    return {
      verdict: 'fail',
      log: `there is no agent command for harness "${harnessName ?? 'claude'}"`,
    };
  }

  // The agent file lives in the harness folder inside the worktree.
  const agentsDir = adapter.dirs?.agents;
  let launch;
  try {
    launch = adapter.command({
      agentName: agent,
      agentFile: agentsDir ? joinPath(wd, agentsDir, `${agent}.md`) : null,
      promptFile: joinPath(execDir, 'context.md'),
      permissionsFile: adapter.permissions ? joinPath(wd, adapter.permissions) : null,
      template: harnessCommand,
    });
  } catch (err) {
    return { verdict: 'fail', log: err.message };
  }

  // A command with shell (custom) runs as is; the others resolve their binary
  // (FACTORY_<NAME>_BIN replaces the binary in the tests).
  const resolved = launch.shell ? launch : binCommand(launch.cmd, launch.args);

  let raw = openStreamDump(execDir, step);
  let r;
  try {
    r = await spawnStream({
      cmd: resolved.cmd,
      args: resolved.args,
      stdin: launch.stdin,
      shell: launch.shell === true,
      cwd: wd,
      env,
      timeoutMs,
      onLine: (line) => {
        if (raw !== null) {
          try {
            writeSync(raw, `${line}\n`);
          } catch {
            closeSync(raw);
            raw = null;
          }
        }
        const formatted = adapter.formatLine
          ? adapter.formatLine(line, { verbose })
          : verbose
            ? line
            : null;
        if (formatted === null) return; // the formatter hides the line
        emit(formatted);
      },
    });
  } finally {
    if (raw !== null) closeSync(raw);
  }

  if (r.interrupted) throw new InterruptedError();

  if (report) report.usage = !r.timedOut ? adapter.usage(r.stdout) : null;

  if (r.timedOut) {
    return { verdict: 'fail', log: `step "${step}" timed out`, timedOut: true };
  }
  if (r.code !== 0) {
    const log = `the agent exited with code ${r.code}\n${r.stderr || ''}`;
    return { verdict: 'fail', log, broken: true };
  }
  return null;
}

// `report` receives what the harness reported about the attempt (`usage`, see usage.js);
// a timed-out attempt reports nothing, whatever it printed before being killed.
async function runAgentStep(
  step,
  {
    worktree: wd,
    execDir,
    env,
    harnessName,
    harnessCommand,
    number,
    baselineTree,
    verbose,
    report,
  },
) {
  // Trees, not `git status`: an edit to a file that was already modified leaves the listing as is.
  const treeBefore = step.read_only ? snapshotTree(wd) : null;

  const prefix = `#${number} [${step.name}]`;
  const failure = await launchAgent({
    step: step.name,
    agent: step.agent,
    worktree: wd,
    execDir,
    env,
    harnessName,
    harnessCommand,
    timeoutMs: step.timeout_minutes * 60 * 1000,
    verbose,
    report,
    emit: (line) => say(number, `${prefix} ${line}`),
  });
  if (failure && !failure.broken) return failure;

  if (step.read_only) {
    // Also after a broken attempt: an edit ends in a fail, so no re-attempt takes it as given.
    // A failed snapshot fails the attempt instead of throwing, so it still gets its usage record.
    try {
      if (snapshotTree(wd) !== treeBefore) {
        return { verdict: 'fail', log: `step "${step.name}" modified the worktree.` };
      }
    } catch (err) {
      return { verdict: 'fail', log: err.message };
    }
  }
  if (failure) return failure;

  recoverArtifacts({ worktree: wd, execDir, step: step.name, prefix, number });

  const verdict = readVerdict(execDir, step.name);
  if (verdict === null) {
    return {
      verdict: 'fail',
      log: `step "${step.name}" did not write "${step.name}.json" (run directory holds: ${listDir(execDir)})`,
      broken: true,
    };
  }
  if (step.read_only && !VERDICTS.includes(verdict.verdict)) {
    const reason = `invalid verdict "${oneLine(verdict.verdict)}"`;
    return { verdict: 'fail', reason, broken: true };
  }
  if (step.scope && verdict.verdict === 'pass') {
    const scopeCheck = { step: step.name, from: step.scope, dir: wd, baselineTree, prefix, number };
    const outOfScope = applyScope(execDir, scopeCheck);
    if (outOfScope) return outOfScope;
  }
  if (step.require_evidence && verdict.verdict === 'pass' && !verdict.evidence) {
    return { verdict: 'fail', reason: 'missing evidence' };
  }
  return verdict;
}

export async function processIssue(config, issue, execDir) {
  const workdir = resolve(config.workdir);
  const number = issue.number;
  const wtd = worktreeDirPath(workdir, number);
  mkdirSync(execDir, { recursive: true });
  throwIfStopping();

  const env = {
    ...process.env,
    FACTORY_ISSUE: String(number),
    FACTORY_RUN_DIR: execDir,
    FACTORY_BRANCH: branchFor(number),
    FACTORY_PROMPT_FILE: joinPath(execDir, 'context.md'),
  };

  removeWorktree(wtd, branchFor(number));

  const fetch = git(['fetch', 'origin', config.base]);
  if (fetch.code !== 0) {
    throw new PipelineError(`could not fetch origin/${config.base}`, {
      log: fetch.stderr,
    });
  }

  const wt = createWorktree(wtd, branchFor(number), `origin/${config.base}`);
  if (wt.code !== 0) {
    throw new PipelineError(`could not create the worktree for issue ${number}`, {
      log: wt.stderr,
    });
  }

  // 2. Setup.
  const setupLog = [];
  for (const command of config.pipeline.setup) {
    const r = await runShellCommand(command, {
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

  // 3. Step loop.
  const steps = config.pipeline.steps;
  const maxIterations = config.pipeline.max_iterations;
  let stepIndex = 0;
  let loopBacks = 0; // on_fail loop-backs counted per issue, not per step
  let reattempts = 0; // of the current step; they are not loop-backs
  let stepsRun = 0;
  let costUsd = null; // stays null until some step reports a cost
  const stats = () => ({ steps: stepsRun, loopBacks, costUsd });

  while (stepIndex < steps.length) {
    const step = steps[stepIndex];
    throwIfStopping();

    const prBlock = step.pr
      ? prContext(config, issue, resolveReviewers(config, { base: config.base }))
      : null;
    // A re-attempt keeps the context: what the broken attempt left behind is not an input.
    if (!reattempts) writeContext(execDir, issue, step, config.base, prBlock);
    removeVerdict({ worktree: wtd, execDir, step: step.name });

    const prefix = `#${number} [${step.name}]`;
    say(number, `${prefix} start`);
    const started = Date.now();
    const report = {};
    let result;
    if (step.pr && !writeDiff(execDir, wtd, `origin/${config.base}`)) {
      result = { verdict: 'fail', reason: NO_DIFF };
    } else if (step.type === 'command') {
      result = await runCommandStep(step, { worktree: wtd, execDir, env });
    } else {
      result = await runAgentStep(step, {
        worktree: wtd,
        execDir,
        env,
        harnessName: config.harness,
        harnessCommand: config.harness_command,
        number,
        baselineTree,
        verbose: config.output.verbose,
        report,
      });
    }
    recordUsage(
      execDir,
      {
        issue: number,
        execution: basename(execDir),
        step: step.name,
        iteration: loopBacks,
        harness: config.harness ?? 'claude',
        agent: step.agent ?? '',
        verdict: result.verdict,
        reason: result.reason ?? null,
        duration_ms: Date.now() - started,
        exit_code: result.exitCode ?? null,
        ...(report.usage ?? NO_USAGE),
        timed_out: result.timedOut === true,
        at: new Date().toISOString(),
      },
      prefix,
      number,
    );
    stepsRun++;
    if (typeof report.usage?.cost_usd === 'number')
      costUsd = (costUsd ?? 0) + report.usage.cost_usd;
    const reason = oneLine(result.reason ?? result.log ?? '');
    const evidenceNote = result.evidence
      ? ` (evidence: ${oneLine(result.evidence.join('; '))})`
      : '';
    say(number, `${prefix} ${result.verdict}${evidenceNote}${reason ? `: ${reason}` : ''}`);

    if (result.broken && step.read_only) {
      if (reattempts < MAX_REATTEMPTS) {
        reattempts++;
        const waitMs = reattemptWaitMs();
        say(
          number,
          `${prefix} re-attempt ${reattempts}/${MAX_REATTEMPTS} in ${waitMs / 1000}s: ${reason}`,
        );
        await sleep(waitMs);
        continue;
      }
      // The step broke, it did not reject the work: `on_fail` is not followed.
      const why = `step "${step.name}" gave no verdict after ${MAX_REATTEMPTS + 1} attempts`;
      return {
        outcome: 'failed',
        log: `${why}: ${result.log || reason}`,
        worktreeDir: wtd,
        execDir,
        keepWorktree: true,
        stats: stats(),
        reason: `${why}: ${reason}`,
      };
    }
    reattempts = 0;

    if (result.verdict === 'pass') {
      stepIndex++;
      continue;
    }

    if (result.verdict === 'needs_info') {
      if (step.needs_info) {
        return {
          outcome: 'needs_info',
          log: `step "${step.name}" requested more information (needs_info)${result.reason ? `: ${oneLine(result.reason)}` : ''}`,
          worktreeDir: wtd,
          execDir,
          keepWorktree: true,
          stats: stats(),
        };
      }
    }

    // Failure (or needs_info in a step without `needs_info` → treated as a failure).
    if (step.on_fail) {
      if (loopBacks >= maxIterations) {
        // Without a diff the agent did not run: <step>.json would be from an earlier attempt.
        const artifact =
          result.reason === NO_DIFF ? NO_DIFF : readArtifactOrLog(execDir, step.name);
        return {
          outcome: 'failed',
          log: artifact
            ? `loop-backs exhausted (max_iterations: ${maxIterations})\n\n${artifact}`
            : `loop-backs exhausted (max_iterations: ${maxIterations})`,
          worktreeDir: wtd,
          execDir,
          keepWorktree: true,
          stats: stats(),
        };
      }
      loopBacks++;
      stepIndex = steps.findIndex((s) => s.name === step.on_fail);
      continue;
    }

    return {
      outcome: 'failed',
      log: result.log || (result.reason && oneLine(result.reason)) || `step "${step.name}" failed`,
      worktreeDir: wtd,
      execDir,
      keepWorktree: true,
      stats: stats(),
      timedOut: result.timedOut,
      reason: reason || undefined,
    };
  }

  // All steps passed.
  if (!steps.some((s) => s.pr)) {
    removeWorktree(wtd);
    return { outcome: 'review', worktreeDir: wtd, execDir, keepWorktree: false, stats: stats() };
  }
  return { outcome: 'ship', worktreeDir: wtd, execDir, keepWorktree: false, stats: stats() };
}
