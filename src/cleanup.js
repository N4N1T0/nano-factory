// Cleanup of worktrees and branches of issues and retros whose PR is already merged (`cleanup` in
// factory.yaml). Only touches `factory/issue-N` and `factory/retro-*` branches with a PR merged at least
// `after_hours` ago.
// A PR closed without merging, a worktree from a failure or an issue in progress is not touched.
// With `stale` (manual `factory cleanup`), an issue left in `factory-in-progress` by a dead run goes back
// to `factory-ready` and its worktree and local branch are deleted.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { removeWorktree, withoutHooks } from './git.js';
import { ghJson, listByLabel, transicion } from './github.js';
import { issueLock, lockPid, pidAlive } from './lock.js';
import { branchFor, prOpen } from './pr.js';
import { RETRO_BRANCH_PREFIX } from './retro.js';

const ISSUE_BRANCH = /^factory\/issue-(\d+)$/;
const ISSUE_WORKTREE = /^issue-\d+$/;
// The worktree of a retro is named after its branch, without `factory/`.
const RETRO_WORKTREE = /^retro-/;
const cleanable = (branch) => ISSUE_BRANCH.test(branch) || branch.startsWith(RETRO_BRANCH_PREFIX);

function git(args, cwd) {
  const run = withoutHooks(args, cwd);
  const r = spawnSync('git', run.args, {
    cwd,
    env: { ...process.env, ...run.env },
    encoding: 'utf8',
  });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Branches with something to clean: worktrees, local branches and branches on origin.
function inventario(config, cwd) {
  const worktrees = new Map(); // branch -> filePath
  const dir = resolve(cwd, config.workdir);
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir)) {
      if (ISSUE_WORKTREE.test(entry) || RETRO_WORKTREE.test(entry))
        worktrees.set(`factory/${entry}`, resolve(dir, entry));
    }
  }
  const local = new Set(
    git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/factory/'], cwd)
      .stdout.split('\n')
      .map((l) => l.trim())
      .filter(cleanable),
  );
  const remote = new Set(
    git(['ls-remote', '--heads', 'origin'], cwd)
      .stdout.split('\n')
      .map((l) => l.split('\t')[1]?.replace('refs/heads/', '') ?? '')
      .filter(cleanable),
  );
  // Issues first, by number; then retros, oldest first.
  const order = (branch) => Number(ISSUE_BRANCH.exec(branch)?.[1] ?? Infinity);
  const branches = [...new Set([...worktrees.keys(), ...local, ...remote])].sort(
    (a, b) => order(a) - order(b) || a.localeCompare(b),
  );
  return { branches, worktrees, local, remote };
}

// Latest merged PR with that head branch, or null.
function prMerged(config, branch) {
  const prs = ghJson([
    'pr',
    'list',
    '-R',
    config.repo,
    '--state',
    'merged',
    '--head',
    branch,
    '--json',
    'number,mergedAt',
  ]);
  return (
    prs
      .filter((p) => p.mergedAt)
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))[0] ?? null
  );
}

// Is there a live process holding the issue's lock?
function lockAlive(workdir, number) {
  const pid = lockPid(workdir, issueLock(number));
  return pid > 0 && pidAlive(pid);
}

// Issues in `factory-in-progress` whose run is dead: no live lock and no open PR.
function staleIssues(config, workdir, log, prefix) {
  const stale = [];
  for (const { number } of listByLabel(config, config.labels.in_progress)) {
    if (lockAlive(workdir, number)) continue;
    const open = prOpen(config, number);
    if (open) {
      log(
        `${prefix} #${number}: ${config.labels.in_progress} but has an open PR (${open.url}): left alone`,
      );
      continue;
    }
    stale.push(number);
  }
  return stale;
}

// Returns each stale issue to `factory-ready` and deletes its worktree and local branch.
function recoverStale(config, number, inv, { opts, cwd, dryRun, log, prefix, hechos }) {
  const { in_progress, ready } = config.labels;
  const branch = branchFor(number);
  const wt = inv.worktrees.get(branch);
  const hasBranch = inv.local.has(branch);
  const doWorktree = opts.worktrees && wt;
  const doBranch = opts.local_branches && hasBranch;
  log(
    `${prefix} #${number}: stale ${in_progress}, ${dryRun ? 'would return' : 'returning'} it to ${ready}`,
  );
  if (dryRun) {
    if (doWorktree) log(`${prefix} #${number}: would delete worktree ${wt}`);
    if (doBranch) log(`${prefix} #${number}: would delete local branch ${branch}`);
  } else {
    // removeWorktree deletes the branch too (best effort); without `local_branches` it is kept.
    if (doWorktree) removeWorktree(wt, doBranch ? branch : undefined);
    if (doBranch && !doWorktree) git(['branch', '-D', branch], cwd);
    transicion(config, number, { remove: [in_progress], poner: [ready] });
    if (doWorktree) log(`${prefix} #${number}: worktree deleted`);
    if (doBranch) log(`${prefix} #${number}: local branch ${branch} deleted`);
  }
  hechos.staleIssues++;
  if (doWorktree) hechos.worktrees++;
  if (doBranch) hechos.localBranches++;
}

// Runs one cleanup pass. `dryRun` only lists what it would do. `stale` also recovers the issues
// left in `factory-in-progress` by a run that is no longer alive.
export function runCleanup(
  config,
  { cwd, dryRun = false, stale = false, log = (l) => process.stdout.write(`${l}\n`) },
) {
  const opts = config.cleanup;
  const workdir = resolve(cwd, config.workdir);
  const inv = inventario(config, cwd);
  const hechos = { worktrees: 0, localBranches: 0, remoteBranches: 0, staleIssues: 0 };
  const prefix = dryRun ? '[cleanup dry-run]' : '[cleanup]';

  // Stale issues first: the merged-PR pass below skips them.
  const recovered = new Set();
  if (stale) {
    try {
      for (const number of staleIssues(config, workdir, log, prefix)) {
        try {
          recoverStale(config, number, inv, { opts, cwd, dryRun, log, prefix, hechos });
          recovered.add(number);
        } catch (err) {
          log(`${prefix} #${number}: error: ${err.message}`);
        }
      }
    } catch (err) {
      log(`${prefix} could not list stale issues: ${err.message}`);
    }
  }

  for (const branch of inv.branches) {
    const number = Number(ISSUE_BRANCH.exec(branch)?.[1]) || null; // null for a retro
    if (recovered.has(number)) continue;
    const label = number ? `#${number}` : branch.slice('factory/'.length);
    try {
      // An issue in progress has its lock alive: nothing of it is touched.
      if (number && lockAlive(workdir, number)) continue;

      const pr = prMerged(config, branch);
      if (!pr) continue; // without a merged PR there is nothing to clean
      const horas = (Date.now() - Date.parse(pr.mergedAt)) / 3600000;
      if (horas < opts.after_hours) continue;

      // 1. Worktree (before the branch: git does not delete a branch in use).
      const wt = inv.worktrees.get(branch);
      if (opts.worktrees && wt) {
        if (dryRun) log(`${prefix} ${label}: would delete worktree ${wt}`);
        else {
          git(['worktree', 'remove', '--force', wt], cwd);
          rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
          log(`${prefix} ${label}: worktree deleted`);
        }
        hechos.worktrees++;
      }

      // 2. Local branch. With squash merge `git branch -d` refuses (the branch is not an ancestor of
      // the base), so -D is used, but only after confirming that the PR is merged.
      if (opts.local_branches && inv.local.has(branch)) {
        if (dryRun) log(`${prefix} ${label}: would delete local branch ${branch}`);
        else {
          const r = git(['branch', '-D', branch], cwd);
          if (r.code !== 0)
            log(`${prefix} ${label}: could not delete ${branch}: ${r.stderr.trim()}`);
          else log(`${prefix} ${label}: local branch ${branch} deleted`);
        }
        hechos.localBranches++;
      }

      // 3. Remote branch.
      if (opts.remote_branches && inv.remote.has(branch)) {
        if (dryRun) log(`${prefix} ${label}: would delete remote branch ${branch}`);
        else {
          const r = git(['push', 'origin', '--delete', branch], cwd);
          if (r.code !== 0)
            log(`${prefix} ${label}: could not delete ${branch} on origin: ${r.stderr.trim()}`);
          else log(`${prefix} ${label}: remote branch ${branch} deleted`);
        }
        hechos.remoteBranches++;
      }
    } catch (err) {
      log(`${prefix} ${label}: error: ${err.message}`);
    }
  }

  const summary = `worktrees ${hechos.worktrees}, local branches ${hechos.localBranches}, remote branches ${hechos.remoteBranches}${hechos.staleIssues ? `, stale issues ${hechos.staleIssues}` : ''}`;
  log(
    `${prefix} summary: ${inv.branches.length || hechos.staleIssues ? summary : 'nothing to clean'}`,
  );
  return hechos;
}
