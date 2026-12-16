// Factory git operations: commits, worktrees and temporary index.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1' };

export function git(args, { cwd = process.cwd(), env = {} } = {}) {
  const r = spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...GIT_ENV, ...env },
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
