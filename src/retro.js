// Retro (handoff §5, Retro contract): a look back over finished executions. The agent writes
// complete files under <retroDir>/proposed/; the code validates their paths and opens the PR.
// State: outcome.final.json in each execution and retro directory, written when it ends. One
// without it (interrupted, killed) does not count: its batch is still pending.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { readVerdict } from './artifacts.js';
import { commitAll, git, removeWorktree } from './git.js';
import { getCommitIdentity } from './github.js';
import { harness } from './harnesses/index.js';
import { InterruptedError } from './interrupt.js';
import { acquireLock, RETRO_LOCK, releaseLock } from './lock.js';
import { launchAgent, oneLine, timestamp } from './pipeline.js';
import { createPr, resolveReviewers } from './pr.js';
import { appendUsage, NO_USAGE, readUsageFile } from './usage.js';

// Has a dot, so it never collides with the <step>.json of a step.
const OUTCOME_FILE = 'outcome.final.json';
const PR_TEMPLATE = '.factory/pr-template.md';
const NA = 'not available';

export const RETRO_BRANCH_PREFIX = 'factory/retro-';

function writeOutcome(dir, data) {
  try {
    writeFileSync(join(dir, OUTCOME_FILE), `${JSON.stringify(data)}\n`);
  } catch (err) {
    console.error(`could not record the outcome in ${dir}: ${err.message}`);
  }
}

function readOutcome(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, OUTCOME_FILE), 'utf8'));
  } catch {
    return null;
  }
}

// Records how an execution ended. Interrupted ones are not recorded: they do not count.
export function recordOutcome(execDir, issue, result, started) {
  if (!['review', 'failed', 'needs_info'].includes(result.outcome)) return;
  if (!existsSync(execDir)) return;
  writeOutcome(execDir, {
    issue,
    outcome: result.outcome,
    reason: oneLine(result.reason ?? result.log ?? '') || null,
    loop_backs: result.stats?.loopBacks ?? null,
    duration_ms: Date.now() - started,
    pr: result.pr?.url ?? null,
    at: new Date().toISOString(),
  });
}

const subdirs = (dir) => (existsSync(dir) ? readdirSync(dir) : []).map((name) => join(dir, name));

// Finished executions after the last finished retro, oldest first.
export function pendingExecutions(config, { cwd = process.cwd() } = {}) {
  const workdir = resolve(cwd, config.workdir);
  const lastRetro = subdirs(join(workdir, 'retros'))
    .map((dir) => readOutcome(dir)?.started_at)
    .filter(Boolean)
    .sort()
    .at(-1);
  return subdirs(join(workdir, 'executions'))
    .flatMap(subdirs)
    .map((dir) => ({ dir, ...readOutcome(dir) }))
    .filter((e) => e.at && (!lastRetro || e.at > lastRetro))
    .sort((a, b) => a.at.localeCompare(b.at));
}

// The batch a retro would read now: at most the `every` most recent; older ones are dropped.
function retroBatch(config, opts) {
  return pendingExecutions(config, opts).slice(-config.retro.every);
}

const shown = (value, format = String) => (typeof value === 'number' ? format(value) : NA);

function sum(records, field) {
  const values = records.map((r) => r[field]).filter((v) => typeof v === 'number');
  return values.length ? values.reduce((a, b) => a + b, 0) : null;
}

function files(dir) {
  return existsSync(dir)
    ? readdirSync(dir)
        .map((name) => join(dir, name))
        .filter((path) => statSync(path).isFile())
    : [];
}

function summary({ dir, issue, outcome, reason, loop_backs, duration_ms, pr }) {
  const records = readUsageFile(dir);
  const timeouts = records.filter((r) => r.timed_out).map((r) => r.step);
  return [
    `### Issue #${issue}: ${dir.split(/[\\/]/).at(-1)}`,
    `- outcome: ${outcome}${reason ? `: ${reason}` : ''}`,
    ...(pr ? [`- pull request: ${pr}`] : []),
    `- loop-backs: ${loop_backs ?? NA}`,
    `- duration: ${shown(duration_ms, (ms) => `${(ms / 1000).toFixed(1)}s`)}`,
    `- cost (estimate): ${shown(sum(records, 'cost_usd'), (c) => `$${c.toFixed(4)}`)}`,
    `- permission denials: ${shown(sum(records, 'permission_denials'))}`,
    `- timeouts: ${timeouts.join(', ') || 'none'}`,
    '- attempts:',
    ...records.map(
      (r) => `  - ${r.step}: ${r.verdict}${r.reason ? `: ${oneLine(String(r.reason))}` : ''}`,
    ),
    `- artifacts: ${files(dir).join(', ')}`,
    `- streams: ${files(join(dir, 'stream')).join(', ') || 'none'}`,
    '',
  ];
}

function writeRetroContext(retroDir, config, batch) {
  const lines = [
    '# Context of the retro',
    '',
    `Retro directory: ${retroDir}`,
    '',
    '## Repository',
    `- base: ${config.base}`,
    '',
    '## Executions',
    '',
    ...batch.flatMap(summary),
  ];
  writeFileSync(join(retroDir, 'context.md'), `${lines.join('\n')}\n`);
}

// Every entry under `dir` that is not a directory, relative to it, with forward slashes.
function proposedFiles(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? proposedFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

function allowedPath(path, dirs) {
  const folders = [dirs.agents, dirs.skills].filter(Boolean);
  return path === PR_TEMPLATE || folders.some((folder) => path.startsWith(`${folder}/`));
}

// Runs the agent and publishes what it proposes. Returns { pr } (null when there is nothing to
// propose); throws on any failure.
async function review(config, { retroDir, worktree, branch }) {
  const fetch = git(['fetch', 'origin', config.base]);
  if (fetch.code !== 0) throw new Error(`could not fetch origin/${config.base}: ${fetch.stderr}`);
  const added = git(['worktree', 'add', worktree, '-b', branch, `origin/${config.base}`]);
  if (added.code !== 0) throw new Error(`could not create the worktree: ${added.stderr}`);

  const env = {
    ...process.env,
    FACTORY_RUN_DIR: retroDir,
    FACTORY_BRANCH: branch,
    FACTORY_PROMPT_FILE: join(retroDir, 'context.md'),
  };
  delete env.FACTORY_ISSUE;

  const started = Date.now();
  const report = {};
  let result = await launchAgent({
    step: 'retro',
    agent: config.retro.agent,
    worktree,
    execDir: retroDir,
    env,
    harnessName: config.harness,
    harnessCommand: config.harness_command,
    timeoutMs: config.pipeline.step_timeout_minutes * 60 * 1000,
    verbose: config.output.verbose,
    report,
    emit: (line) => console.log(`[retro] ${line}`),
  });
  if (!result) {
    // An agent that joins its cwd to the relative run directory writes in the worktree (issue #133).
    const stray = join(worktree, relative(process.cwd(), retroDir));
    if (!existsSync(join(retroDir, 'retro.json')) && existsSync(stray))
      cpSync(stray, retroDir, { recursive: true, force: false });
    result = readVerdict(retroDir, 'retro') ?? {
      verdict: 'fail',
      log: 'the agent did not write "retro.json"',
    };
  }
  appendUsage(retroDir, {
    issue: null,
    execution: retroDir.split(/[\\/]/).at(-1),
    step: 'retro',
    iteration: 0,
    harness: config.harness,
    agent: config.retro.agent,
    verdict: result.verdict,
    reason: result.reason ?? null,
    duration_ms: Date.now() - started,
    exit_code: null,
    ...(report.usage ?? NO_USAGE),
    timed_out: result.timedOut === true,
    at: new Date().toISOString(),
  });
  if (result.verdict !== 'pass') {
    throw new Error(oneLine(result.reason ?? result.log ?? `verdict ${result.verdict}`));
  }

  const proposed = join(retroDir, 'proposed');
  const paths = proposedFiles(proposed);
  const refused = paths.filter((p) => !allowedPath(p, harness(config.harness).dirs));
  if (refused.length) throw new Error(`proposed paths not allowed: ${refused.join(', ')}`);
  if (!paths.length) return { pr: null };

  const { title, body } = JSON.parse(readFileSync(join(retroDir, 'retro.json'), 'utf8'));
  if (![title, body].every((v) => typeof v === 'string' && v.trim()))
    throw new Error('retro.json proposes files but has no `title` or `body`');

  for (const path of paths) {
    mkdirSync(dirname(join(worktree, path)), { recursive: true });
    cpSync(join(proposed, path), join(worktree, path));
  }
  // The files may be the same as on the base branch: then there is nothing to publish.
  if (!git(['status', '--porcelain', '--ignored', '--', ...paths], { cwd: worktree }).stdout.trim())
    return { pr: null };

  commitAll(worktree, title, getCommitIdentity(), paths);
  const push = git(['push', 'origin', branch], { cwd: worktree });
  if (push.code !== 0) throw new Error(`could not push: ${push.stderr}`);
  const reviewers = resolveReviewers(config, { base: config.base });
  return { pr: createPr(config, { title, body, branch, reviewers }) };
}

// Runs one retro over the pending executions. A failure is logged and consumes the batch;
// an interruption is thrown (InterruptedError) and leaves it pending. Only one runs at a time:
// with another one alive it throws LockError.
export async function runRetro(config, { cwd = process.cwd() } = {}) {
  const workdir = resolve(cwd, config.workdir);
  acquireLock(workdir, RETRO_LOCK);
  try {
    return await runBatch(config, { cwd, workdir });
  } finally {
    releaseLock(workdir, RETRO_LOCK);
  }
}

async function runBatch(config, { cwd, workdir }) {
  const batch = retroBatch(config, { cwd });
  if (!batch.length) {
    console.log('[retro] no pending executions: nothing to do.');
    return { outcome: 'none' };
  }

  const startedAt = new Date().toISOString();
  const stamp = timestamp();
  const retroDir = join(workdir, 'retros', stamp);
  const worktree = join(workdir, `retro-${stamp}`);
  const branch = `${RETRO_BRANCH_PREFIX}${stamp}`;
  mkdirSync(retroDir, { recursive: true });
  console.log(`[retro] start: ${batch.length} execution(s)`);

  let published = false;
  try {
    writeRetroContext(retroDir, config, batch);
    const { pr } = await review(config, { retroDir, worktree, branch });
    published = pr !== null;
    writeOutcome(retroDir, { started_at: startedAt, outcome: 'pass', pr: pr?.url ?? null });
    console.log(
      pr ? `[retro] pass: PR ${pr.url}` : '[retro] pass: nothing to propose, no pull request',
    );
    return { outcome: 'pass', pr };
  } catch (err) {
    if (err instanceof InterruptedError) throw err;
    writeOutcome(retroDir, { started_at: startedAt, outcome: 'failed', reason: err.message });
    console.log(`[retro] failed: ${err.message}`);
    return { outcome: 'failed', reason: err.message };
  } finally {
    // A published branch stays until clean-up sees its PR merged; the worktree is not needed.
    removeWorktree(worktree, published ? undefined : branch);
  }
}

// `factory retro --dry-run`: lists the batch. Reads the disk only.
export function dryRunRetro(config, { cwd = process.cwd() } = {}) {
  const batch = retroBatch(config, { cwd });
  if (!batch.length) {
    console.log('[retro] no pending executions: nothing to do.');
    return;
  }
  console.log(`Dry-run of the retro: ${batch.length} execution(s) would enter.`);
  for (const e of batch) {
    console.log(`  #${e.issue}  ${e.dir.split(/[\\/]/).at(-1)}: ${e.outcome}`);
  }
  console.log('Dry-run: nothing has been changed.');
}
