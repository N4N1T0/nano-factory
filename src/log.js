// Durable per-issue log: every `#N [step]` line shown live is also appended to
// <workdir>/../logs/issue-N.log (default .factory/logs/issue-N.log), and each issue run ends
// with one summary line. The log is for the operator: if it cannot be written, the run carries on.

import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

// Files of the runs in progress, by issue number.
const open = new Map();

export function logDir(workdir) {
  return resolve(workdir, '..', 'logs');
}

export function logPath(workdir, number) {
  return resolve(logDir(workdir), `issue-${number}.log`);
}

function append(file, text) {
  try {
    appendFileSync(file, text);
  } catch {
    // best effort
  }
}

// Begins a run of the issue: appends a separator (a re-run appends, never truncates).
export function startRunLog(workdir, number) {
  const file = logPath(workdir, number);
  try {
    mkdirSync(logDir(workdir), { recursive: true });
  } catch {
    // best effort
  }
  const populated = existsSync(file) && statSync(file).size > 0;
  append(file, `${populated ? '\n' : ''}═══ run ${new Date().toISOString()} ═══\n`);
  open.set(number, file);
}

export function endRunLog(number) {
  open.delete(number);
}

// Prints a line of the issue's output and appends it to its log.
export function say(number, line) {
  process.stdout.write(`${line}\n`);
  const file = open.get(number);
  if (file) append(file, `${line}\n`);
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

// One line per finished issue: issue, steps run, loop-backs, duration, cost, PR URL or failure reason.
export function summaryLine({
  number,
  outcome,
  steps = 0,
  loopBacks = 0,
  durationMs,
  costUsd,
  pr,
  reason,
}) {
  const cost = typeof costUsd === 'number' ? `$${costUsd.toFixed(4)}` : 'cost n/a';
  const end =
    outcome === 'review'
      ? pr?.url
        ? `PR ${pr.url}`
        : 'no PR'
      : `${{ needs_info: 'needs info', interrupted: 'interrupted, back to ready' }[outcome] ?? 'failed'}${reason ? `: ${reason}` : ''}`;
  return `#${number} summary: ${steps} steps, ${loopBacks} loop-backs, ${seconds(durationMs)}, ${cost}, ${end}`;
}

// Log files of the issues in `records`, with the path as the CLI prints it (relative to cwd).
export function logsFor(records, workdir, cwd) {
  // Retro records belong to no issue: they have no issue log.
  const numbers = records.filter((r) => r.issue !== null).map((r) => Number(r.issue));
  const issues = [...new Set(numbers)].sort((a, b) => a - b);
  return issues.map((issue) => {
    const file = logPath(workdir, issue);
    return {
      issue,
      path: relative(cwd, file).replace(/\\/g, '/'),
      exists: existsSync(file),
    };
  });
}
