import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sandbox } from './helpers/sandbox.mjs';

const HORA = 3600 * 1000;
const hace = (horas) => new Date(Date.now() - horas * HORA).toISOString();

const pr = (number, { mergedHoursAgo, state = 'closed' } = {}) => ({
  number,
  state,
  merged_at: mergedHoursAgo === undefined ? undefined : hace(mergedHoursAgo),
  head: { ref: `factory/issue-${number}` },
  url: `https://github.com/acme/widgets/pull/${number}`,
});

// Un issue con worktree, rama local y rama en origin, como deja una ejecución que terminó bien.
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

test('cleanup --dry-run lista lo que borraría y no toca nada', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 24 }),
    pulls: [pr(7, { mergedHoursAgo: 48, state: 'closed' })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\[limpieza dry-run\] #7: borraría el worktree/);
  assert.match(r.stdout, /\[limpieza dry-run\] #7: borraría la rama local factory\/issue-7/);
  assert.match(r.stdout, /\[limpieza dry-run\] #7: borraría la rama remota factory\/issue-7/);
  assert.match(r.stdout, /resumen: worktrees 1, ramas locales 1, ramas remotas 1/);
  assert.notEqual(ramaLocal(sb), '');
  assert.notEqual(ramaRemota(sb), '');
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.deepEqual(sb.ghWrites(), []);
});

test('cleanup borra worktree, rama local y rama remota de una PR mergeada hace más de after_hours', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 24 }),
    pulls: [pr(7, { mergedHoursAgo: 48 })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /worktree borrado/);
  assert.match(r.stdout, /rama local factory\/issue-7 borrada/);
  assert.match(r.stdout, /rama remota factory\/issue-7 borrada/);
  assert.ok(!existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.equal(ramaLocal(sb), '');
  assert.equal(ramaRemota(sb), '');
});

test('una PR mergeada hace menos de after_hours no se toca', (t) => {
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

test('una PR cerrada sin merge no se toca nunca', (t) => {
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

test('con worktrees: false el worktree se conserva y la rama local no se borra en su uso', (t) => {
  const sb = sandbox(t, {
    config: CFG({ enabled: true, after_hours: 0, worktrees: false }),
    pulls: [pr(7, { mergedHoursAgo: 48 })],
  });
  ejecucionTerminada(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
  assert.match(r.stdout, /no se borra factory\/issue-7/);
  assert.notEqual(ramaLocal(sb), '');
  assert.equal(ramaRemota(sb), '');
});

test('cleanup.after_hours negativo o una subopción no booleana se rechazan', (t) => {
  const sb = sandbox(t, { config: CFG({ enabled: true, after_hours: -1, worktrees: 'si' }) });

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 1);
  assert.match(r.stderr, /cleanup\.after_hours/);
  assert.match(r.stderr, /cleanup\.worktrees/);
});
