import { readShip } from './artifacts.js';
import { removeWorktree } from './git.js';
import { gh, ghJson, transicion } from './github.js';
import { configuredLabels } from './labels.js';
import { acquireLock, releaseLock } from './lock.js';
import { processIssue } from './pipeline.js';
import { openPr, prOpen, resolveReviewers, validateShip } from './pr.js';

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
export async function executeIssue(config, issue, { force = false } = {}) {
  const number = issue.number;
  if (config.output.separator) process.stdout.write(`${separatorLine(issue)}\n`);
  acquireLock(config.workdir, number);

  try {
    claimIssue(config, number);

    const open = prOpen(config, number);
    if (open && !force) {
      finish(config, number, { outcome: 'failed', log: `PR already open: ${open.url}` });
      const body = `Issue #${number} already has an open PR: ${open.url}\n\nUse \`factory ${number} --force\` to update it.`;
      commentIssue(config, number, body);
      return { result: { outcome: 'failed' }, issue };
    }

    let result;
    try {
      result = await processIssue(config, issue);
    } catch (err) {
      result = { outcome: 'failed', log: [err.message, err.log].filter(Boolean).join('\n') };
    }

    if (result.outcome === 'ship') {
      return publicarPR(config, issue, result, { force });
    }

    finish(config, number, result);
    return { result, issue };
  } finally {
    releaseLock(config.workdir, number);
  }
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
    return { result: { outcome: 'failed' }, issue };
  }
  if (read.invalid) {
    finish(config, number, {
      outcome: 'failed',
      log: `ship.json is not valid JSON: ${read.invalid}`,
    });
    commentIssue(config, number, `ship.json is not valid JSON: ${read.invalid}`);
    return { result: { outcome: 'failed' }, issue };
  }
  const { ship } = read;

  const reviewers = resolveReviewers(config, { base: config.base }).map((r) => r.mention);
  const problems = validateShip(ship, { number, reviewers });
  if (problems.length) {
    finish(config, number, { outcome: 'failed', log: problems.join('\n') });
    commentIssue(config, number, `ship.json is not valid:\n- ${problems.join('\n- ')}`);
    return { result: { outcome: 'failed' }, issue };
  }

  let pr;
  try {
    pr = openPr(config, issue, ship, { worktreeDir: result.worktreeDir, force });
  } catch (err) {
    finish(config, number, { outcome: 'failed', log: err.message });
    commentIssue(config, number, `Could not publish the PR: ${err.message}`);
    return { result: { outcome: 'failed' }, issue };
  }

  // Success: deletes the local worktree, keeps the execution directory.
  removeWorktree(result.worktreeDir);

  finish(config, number, { outcome: 'review' });
  const body = `PR published: ${pr.url}`;
  commentIssue(config, number, body);
  return { result: { outcome: 'review', pr }, issue };
}
