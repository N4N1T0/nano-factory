import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox } from './helpers/sandbox.mjs';
import { test } from './helpers/shard.mjs';

const HORA = 3600 * 1000;
const hace = (horas) => new Date(Date.now() - horas * HORA).toISOString();

const pr = (number, { mergedHoursAgo, state = 'closed' } = {}) => ({
  number,
  state,
  merged_at: mergedHoursAgo === undefined ? undefined : hace(mergedHoursAgo),
  head: { ref: `factory/issue-${number}` },
  url: `https://github.com/acme/widgets/pull/${number}`,
});

// An issue with a worktree, a local branch and a branch on origin, as left by a run that finished well.
function ejecucionTerminada(sb, n = 7) {
  sb.git(
    'worktree',
    'add',
    '-q',
    `.factory/work/issue-${n}`,
    '-b',
    `factory/issue-${n}`,
    'origin/main',
  );
  sb.git('push', '-q', 'origin', `factory/issue-${n}`);
}

const ramaLocal = (sb, n = 7) => sb.git('branch', '--list', `factory/issue-${n}`).trim();
const ramaRemota = (sb, n = 7) =>
  sb.git('ls-remote', '--heads', 'origin', `refs/heads/factory/issue-${n}`).trim();

const CFG = (cleanup) => ({ repo: 'acme/widgets', cleanup });

test('cleanup --dry-run lists what it would delete and touches nothing', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 24 }),
    pulls: [pr(7, { mergedHoursAgo: 48, state: 'closed' })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\[cleanup dry-run\] #7: would delete worktree/);
  assert.match(r.stdout, /\[cleanup dry-run\] #7: would delete local branch factory\/issue-7/);
  assert.match(r.stdout, /\[cleanup dry-run\] #7: would delete remote branch factory\/issue-7/);
  assert.match(r.stdout, /summary: worktrees 1, local branches 1, remote branches 1/);
  assert.notEqual(ramaLocal(sb), '');
  assert.notEqual(ramaRemota(sb), '');
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.deepEqual(sb.ghWrites(), []);
});

test('cleanup deletes the worktree, local branch and remote branch of a PR merged more than after_hours ago', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 24 }),
    pulls: [pr(7, { mergedHoursAgo: 48 })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /worktree deleted/);
  assert.match(r.stdout, /local branch factory\/issue-7 deleted/);
  assert.match(r.stdout, /remote branch factory\/issue-7 deleted/);
  assert.ok(!existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.equal(ramaLocal(sb), '');
  assert.equal(ramaRemota(sb), '');
});

test('a PR merged less than after_hours ago is not touched', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 24 }),
    pulls: [pr(7, { mergedHoursAgo: 1 })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.notEqual(ramaLocal(sb), '');
  assert.notEqual(ramaRemota(sb), '');
});

test('a closed PR without a merge is never touched', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 0 }),
    pulls: [pr(7, { state: 'closed' })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.notEqual(ramaLocal(sb), '');
  assert.notEqual(ramaRemota(sb), '');
});

test('with worktrees: false the worktree is kept and the local branch is not deleted while in use', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 0, worktrees: false }),
    pulls: [pr(7, { mergedHoursAgo: 48 })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.match(r.stdout, /could not delete factory\/issue-7/);
  assert.notEqual(ramaLocal(sb), '');
  assert.equal(ramaRemota(sb), '');
});

test('a negative cleanup.after_hours or a non-boolean sub-option is rejected', (t) => {
  const sb = sandbox(t, { config: CFG({ enabled: true, after_hours: -1, worktrees: 'yes' }) });

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 1);
  assert.match(r.stderr, /cleanup\.after_hours/);
  assert.match(r.stderr, /cleanup\.worktrees/);
});
