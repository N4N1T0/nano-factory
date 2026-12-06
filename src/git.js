// Operaciones de git de la factory: identidad fija, worktrees e índice temporal.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'factory',
  GIT_AUTHOR_EMAIL: 'factory@example.invalid',
  GIT_COMMITTER_NAME: 'factory',
  GIT_COMMITTER_EMAIL: 'factory@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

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

// Mejor esfuerzo. git no permite borrar la rama mientras un worktree la use: primero el worktree.
export function removeWorktree(dir, branch) {
  git(['worktree', 'remove', '--force', dir]);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  if (branch) git(['branch', '-D', branch]);
}

// Índice temporal: captura también los no rastreados sin tocar el índice del worktree.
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

export function commitAll(dir, title) {
  const add = git(['add', '-A'], { cwd: dir });
  if (add.code !== 0) throw new Error(`no se pudo hacer git add: ${add.stderr}`);
  const commit = git(['commit', '-m', `factory: ${title}`], { cwd: dir });
  if (commit.code !== 0) throw new Error(`no se pudo hacer commit: ${commit.stderr}`);
}
