// Cleanup of worktrees and branches of issues whose PR is already merged (`cleanup` in factory.yaml).
// Only touches `factory/issue-N` branches with a PR merged at least `after_hours` ago.
// A PR closed without merging, a worktree from a failure or an issue in progress is not touched.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { ghJson } from './github.js';
import { lockFile, pidAlive } from './lock.js';
import { branchFor } from './pr.js';

const BRANCH = /^factory\/issue-(\d+)$/;
const WORKTREE = /^issue-(\d+)$/;

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Issue numbers with something to clean: worktrees, local branches and branches on origin.
function inventario(config, cwd) {
  const worktrees = new Map(); // number -> filePath
  const dir = resolve(cwd, config.workdir);
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir)) {
      const m = WORKTREE.exec(entry);
      if (m) worktrees.set(Number(m[1]), resolve(dir, entry));
    }
  }
  const local = new Set(
    git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/factory/'], cwd)
      .stdout.split('\n')
      .map((l) => l.trim())
      .filter((l) => BRANCH.test(l)),
  );
  const remote = new Set(
    git(['ls-remote', '--heads', 'origin'], cwd)
      .stdout.split('\n')
      .map((l) => l.split('\t')[1]?.replace('refs/heads/', '') ?? '')
      .filter((l) => BRANCH.test(l)),
  );
  const numbers = new Set([
    ...worktrees.keys(),
    ...[...local, ...remote].map((b) => Number(BRANCH.exec(b)[1])),
  ]);
  return { numbers: [...numbers].sort((a, b) => a - b), worktrees, local, remote };
}

// Latest merged PR whose head branch is factory/issue-N, or null.
function prMerged(config, number) {
  const prs = ghJson([
    'pr',
    'list',
    '-R',
    config.repo,
    '--state',
    'merged',
    '--head',
    branchFor(number),
    '--json',
    'number,mergedAt',
  ]);
  return (
    prs
      .filter((p) => p.mergedAt)
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))[0] ?? null
  );
}

// Runs one cleanup pass. `dryRun` only lists what it would do.
export function runCleanup(
  config,
  { cwd, dryRun = false, log = (l) => process.stdout.write(`${l}\n`) },
) {
  const opts = config.cleanup;
  const workdir = resolve(cwd, config.workdir);
  const inv = inventario(config, cwd);
  const hechos = { worktrees: 0, localBranches: 0, remoteBranches: 0 };
  const prefix = dryRun ? '[cleanup dry-run]' : '[cleanup]';

  for (const number of inv.numbers) {
    const branch = branchFor(number);
    try {
      // An issue in progress has its lock alive: nothing of it is touched.
      const lock = lockFile(workdir, number);
      if (existsSync(lock)) {
        const pid = Number((readFileSync(lock, 'utf8') || '').trim() || '0');
        if (pid > 0 && pidAlive(pid)) continue;
      }

      const pr = prMerged(config, number);
      if (!pr) continue; // without a merged PR there is nothing to clean
      const horas = (Date.now() - Date.parse(pr.mergedAt)) / 3600000;
      if (horas < opts.after_hours) continue;

      // 1. Worktree (before the branch: git does not delete a branch in use).
      const wt = inv.worktrees.get(number);
      if (opts.worktrees && wt) {
        if (dryRun) log(`${prefix} #${number}: would delete worktree ${wt}`);
        else {
          git(['worktree', 'remove', '--force', wt], cwd);
          rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
          log(`${prefix} #${number}: worktree deleted`);
        }
        hechos.worktrees++;
      }

      // 2. Local branch. With squash merge `git branch -d` refuses (the branch is not an ancestor of
      // the base), so -D is used, but only after confirming that the PR is merged.
      if (opts.local_branches && inv.local.has(branch)) {
        if (dryRun) log(`${prefix} #${number}: would delete local branch ${branch}`);
        else {
          const r = git(['branch', '-D', branch], cwd);
          if (r.code !== 0)
            log(`${prefix} #${number}: could not delete ${branch}: ${r.stderr.trim()}`);
          else log(`${prefix} #${number}: local branch ${branch} deleted`);
        }
        hechos.localBranches++;
      }

      // 3. Remote branch.
      if (opts.remote_branches && inv.remote.has(branch)) {
        if (dryRun) log(`${prefix} #${number}: would delete remote branch ${branch}`);
        else {
          const r = git(['push', 'origin', '--delete', branch], cwd);
          if (r.code !== 0)
            log(`${prefix} #${number}: could not delete ${branch} on origin: ${r.stderr.trim()}`);
          else log(`${prefix} #${number}: remote branch ${branch} deleted`);
        }
        hechos.remoteBranches++;
      }
    } catch (err) {
      log(`${prefix} #${number}: error: ${err.message}`);
    }
  }

  const summary = `worktrees ${hechos.worktrees}, local branches ${hechos.localBranches}, remote branches ${hechos.remoteBranches}`;
  log(`${prefix} summary: ${inv.numbers.length ? summary : 'nothing to clean'}`);
  return hechos;
}
