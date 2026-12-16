import { resolve } from 'node:path';
import { readShip } from './artifacts.js';
import { removeWorktree } from './git.js';
import { gh, ghJson, transicion } from './github.js';
import { InterruptedError, stopRequested } from './interrupt.js';
import { configuredLabels } from './labels.js';
import { acquireLock, issueLock, releaseLock } from './lock.js';
import { endRunLog, say, startRunLog, summaryLine } from './log.js';
import { execDirPath, oneLine, processIssue, worktreeDirPath } from './pipeline.js';
import { branchFor, openPr, prOpen, resolveReviewers, validateShip } from './pr.js';
import { recordOutcome } from './retro.js';

export function labelNames(config) {
  return configuredLabels(config);
}

function hasLabel(issue, name) {
  return (issue.labels || []).some((l) => l.name.toLowerCase() === name.toLowerCase());
}

// Claim: removes factory-ready and the results of earlier runs, and adds factory-in-progress.
export function claimIssue(config, number) {
  const { ready, failed, needs_info, review, in_progress } = config.labels;
  transicion(config, number, { remove: [ready, failed, needs_info, review], poner: [in_progress] });
}

// Adds a comment to the issue.
export function commentIssue(config, number, body) {
  gh(['issue', 'comment', String(number), '--repo', config.repo, '--body', body]);
}

export function finish(config, number, result) {
  const { in_progress, review, failed, needs_info } = config.labels;
  const final = { review, failed, needs_info }[result.outcome];
  transicion(config, number, { remove: [in_progress], poner: final ? [final] : [] });
  if (result.outcome === 'failed') {
    commentIssue(
      config,
      number,
      `Factory failed on issue #${number}.\n\n\`\`\`\n${result.log}\n\`\`\``,
    );
  } else if (result.outcome === 'needs_info') {
    commentIssue(
      config,
      number,
      `Factory needs more information on issue #${number}.\n\n${result.log}`,
    );
  }
}

// Runs the pipeline of an issue by number (manual mode).
export async function runManual(config, number, { force = false } = {}) {
  const issue = ghJson([
    'issue',
    'view',
    String(number),
    '-R',
    config.repo,
    '--json',
    'number,title,body,state,labels,comments',
  ]);

  if (hasLabel(issue, config.labels.in_progress) && !force) {
    throw new Error(
      `issue ${number} is already in \`${config.labels.in_progress}\`. Use \`--force\` to restart it.`,
    );
  }

  return executeIssue(config, issue, { force });
}

// Line that marks the start of an issue in the execution log (`output.separator`).
export function separatorLine(issue) {
  return `── #${issue.number} ${issue.title ?? ''} `.padEnd(72, '─');
}

// Cycle of an issue: lock, claim, rejection if there is an open PR without force, pipeline and publication or finalization.
export async function executeIssue(config, issue, { force = false, onClaim } = {}) {
  const number = issue.number;
  // A stop was requested before this issue was claimed: nothing to undo.
  if (stopRequested()) return { result: { outcome: 'interrupted' }, issue };
  acquireLock(config.workdir, issueLock(number));
  const started = Date.now();
  startRunLog(config.workdir, number);
  if (config.output.separator) say(number, separatorLine(issue));

  try {
    claimIssue(config, number);
    onClaim?.();

    const open = prOpen(config, number);
    if (open && !force) {
      finish(config, number, { outcome: 'failed', log: `PR already open: ${open.url}` });
      const body = `Issue #${number} already has an open PR: ${open.url}\n\nUse \`factory ${number} --force\` to update it.`;
      commentIssue(config, number, body);
      const early = { outcome: 'failed', log: `PR already open: ${open.url}` };
      announce(number, early, started);
      return { result: { outcome: 'failed' }, issue };
    }

    const execDir = execDirPath(resolve(config.workdir), number);
    let result;
    try {
      result = await processIssue(config, issue, execDir);
    } catch (err) {
      if (err instanceof InterruptedError) {
        const done = recoverInterrupted(config, number);
        announce(number, done.result, started);
        return { ...done, issue };
      }
      result = { outcome: 'failed', log: [err.message, err.log].filter(Boolean).join('\n') };
    }

    let done;
    if (result.outcome === 'ship') {
      done = publicarPR(config, issue, result, { force });
    } else {
      finish(config, number, result);
      done = { result, issue };
    }
    const final = { ...result, ...done.result };
    recordOutcome(execDir, number, final, started);
    announce(number, final, started);
    return done;
  } finally {
    endRunLog(number);
    releaseLock(config.workdir, issueLock(number));
  }
}

// A stop signal arrived before the pipeline reached `ship`: the issue goes back to `factory-ready`
// and its worktree and local branch are deleted, so the next run starts clean.
function recoverInterrupted(config, number) {
  const { in_progress, ready } = config.labels;
  removeWorktree(worktreeDirPath(resolve(config.workdir), number), branchFor(number));
  transicion(config, number, { remove: [in_progress], poner: [ready] });
  return { result: { outcome: 'interrupted' } };
}

// Prints (and logs) the end-of-issue summary line.
function announce(number, result, started) {
  const { steps, loopBacks, costUsd } = result.stats ?? {};
  say(
    number,
    summaryLine({
      number,
      outcome: result.outcome,
      steps,
      loopBacks,
      durationMs: Date.now() - started,
      costUsd,
      pr: result.pr,
      reason: result.reason ?? oneLine(result.log ?? ''),
    }),
  );
}

// Validates ship.json and publishes the PR (commit, push, gh pr create).
function publicarPR(config, issue, result, { force }) {
  const number = issue.number;
  const read = readShip(result.execDir);
  if (read.ausente) {
    finish(config, number, {
      outcome: 'failed',
      log: `the ship step did not write ${read.ausente}`,
    });
    commentIssue(
      config,
      number,
      `The ship step did not write ship.json in the execution directory.`,
    );
    return {
      result: { outcome: 'failed', log: `the ship step did not write ${read.ausente}` },
      issue,
    };
  }
  if (read.invalid) {
    finish(config, number, {
      outcome: 'failed',
      log: `ship.json is not valid JSON: ${read.invalid}`,
    });
    commentIssue(config, number, `ship.json is not valid JSON: ${read.invalid}`);
    return {
      result: { outcome: 'failed', log: `ship.json is not valid JSON: ${read.invalid}` },
      issue,
    };
  }
  const { ship } = read;

  const reviewers = resolveReviewers(config, { base: config.base }).map((r) => r.mention);
  const problems = validateShip(ship, { number, reviewers });
  if (problems.length) {
    finish(config, number, { outcome: 'failed', log: problems.join('\n') });
    commentIssue(config, number, `ship.json is not valid:\n- ${problems.join('\n- ')}`);
    return { result: { outcome: 'failed', log: problems.join('\n') }, issue };
  }

  let pr;
  try {
    pr = openPr(config, issue, ship, { worktreeDir: result.worktreeDir, force });
  } catch (err) {
    finish(config, number, { outcome: 'failed', log: err.message });
    commentIssue(config, number, `Could not publish the PR: ${err.message}`);
    return { result: { outcome: 'failed', log: err.message }, issue };
  }

  // Success: deletes the local worktree, keeps the execution directory.
  removeWorktree(result.worktreeDir);

  finish(config, number, { outcome: 'review' });
  const body = `PR published: ${pr.url}`;
  commentIssue(config, number, body);
  return { result: { outcome: 'review', pr }, issue };
}
