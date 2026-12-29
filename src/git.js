// Factory git operations: commits, worktrees and temporary index.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1' };

// The subcommands that record and publish what an execution produced.
const HOOKLESS = ['add', 'commit', 'push'];

// Arguments and environment that run `git <args>` without any git hook, so that nothing planted
// during an execution runs there. `--no-verify` would skip only some of them. `core.hooksPath`
// covers the hook scripts, `core.fsmonitor` is a hook of its own setting, and config-based hooks
// (git 2.54+) are only disabled one by one, by name; `--config-env` takes a name that holds `=`.
export function withoutHooks(args, cwd) {
  if (!HOOKLESS.includes(args[0])) return { args, env: {} };
  const found = spawnSync(
    'git',
    ['config', '-z', '--name-only', '--get-regexp', '^hook\\..*\\.(command|event)$'],
    { cwd, encoding: 'utf8' },
  );
  const names = new Set(
    (found.stdout || '')
      .split('\0')
      .filter(Boolean)
      .map((key) => key.slice(0, key.lastIndexOf('.'))),
  );
  return {
    args: [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      ...[...names].map((name) => `--config-env=${name}.enabled=FACTORY_HOOK_ENABLED`),
      ...args,
    ],
    env: { FACTORY_HOOK_ENABLED: 'false' },
  };
}

export function git(args, { cwd = process.cwd(), env = {} } = {}) {
  const run = withoutHooks(args, cwd);
  const r = spawnSync('git', run.args, {
    cwd,
    env: { ...process.env, ...GIT_ENV, ...env, ...run.env },
    encoding: 'utf8',
  });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function createWorktree(dir, branch, base) {
  return git(['worktree', 'add', dir, '-b', branch, base]);
}

// Best effort. git does not allow deleting the branch while a worktree uses it: the worktree goes first.
export function removeWorktree(dir, branch) {
  git(['worktree', 'remove', '--force', dir]);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  git(['worktree', 'prune']);
  if (branch) git(['branch', '-D', branch]);
}

// Temporary index: also captures untracked files without touching the worktree's index.
export function snapshotTree(dir) {
  const tmp = mkdtempSync(join(tmpdir(), 'factory-index-'));
  try {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') };
    git(['add', '-A'], { cwd: dir, env });
    return git(['write-tree'], { cwd: dir, env }).stdout.trim();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// With `paths`, only those are committed, even if ignored; without, everything in the worktree.
export function commitAll(dir, title, { name, email }, paths) {
  const add = git(paths ? ['add', '-f', '--', ...paths] : ['add', '-A'], { cwd: dir });
  if (add.code !== 0) throw new Error(`could not run git add: ${add.stderr}`);
  const commit = git(['commit', '-m', `factory: ${title}`], {
    cwd: dir,
    env: {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    },
  });
  if (commit.code !== 0) throw new Error(`could not commit: ${commit.stderr}`);
}
