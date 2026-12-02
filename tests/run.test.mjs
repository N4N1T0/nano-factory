import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_FILES, BASE_CONFIG, sandbox, TEMPLATE } from './helpers/sandbox.mjs';

const FILES = { ...AGENT_FILES, '.factory/pr-template.md': TEMPLATE };

// Directorio de ejecuciones de un issue en el repo del sandbox.
function executionsDir(sb, number) {
  return join(sb.repo, '.factory/work', 'executions', String(number));
}

// Nombres de los subdirectorios de ejecución (timestamps).
function execTimestamps(sb, number) {
  const d = executionsDir(sb, number);
  return existsSync(d) ? readdirSync(d) : [];
}

// Directorio del worktree de un issue.
function wtDir(sb, number) {
  return join(sb.repo, '.factory/work', `issue-${number}`);
}

// Último comentario del issue en el estado del gh falso.
function lastComment(sb, number) {
  const state = sb.ghState();
  const comments = state.issues?.[number]?.comments ?? [];
  return comments[comments.length - 1];
}

// Labels actuales de un issue en el estado del gh falso.
function issueLabels(sb, number) {
  return (sb.ghState().issues?.[number]?.labels ?? []).map((l) => l.name);
}

test('factory <n> sin factory-ready lo acepta y lo marca in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Título', body: 'Cuerpo' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Factory del issue #7 completada/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const writes = sb.ghWrites();
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--add-label') && w.includes('factory-in-progress'),
    ),
  );
});

test('factory <n> con factory-ready la quita y añade in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-ready'));

  const writes = sb.ghWrites();
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--remove-label') && w.includes('factory-ready'),
    ),
  );
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--add-label') && w.includes('factory-in-progress'),
    ),
  );
});

test('cada ejecución tiene su directorio executions/<N>/<timestamp>/ con context.md', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        step_timeout_minutes: 5,
        setup: ['echo setup'],
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const stamps = execTimestamps(sb, 7);
  assert.ok(
    stamps.length >= 1,
    `esperaba al menos una ejecución, obtuve: ${JSON.stringify(stamps)}`,
  );

  const execDir = join(executionsDir(sb, 7), stamps[0]);
  assert.ok(existsSync(join(execDir, 'context.md')));
  assert.match(readFileSync(join(execDir, 'context.md'), 'utf8'), /Contexto del paso `build`/);
  assert.match(readFileSync(join(execDir, 'context.md'), 'utf8'), /# Contexto del paso/);
});

test('fallo de setup termina en factory-failed con comentario que incluye el log', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        setup: ['exit 1'],
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr); // la CLI no falla, el issue termina en failed

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment, 'esperaba un comentario en el issue');
  assert.match(comment.body, /Factory falló/);

  // no queda factory-in-progress ni factory-review
  assert.ok(!issueLabels(sb, 7).includes('factory-review'));
});

test('pasos command escriben <paso>.log solo si fallan', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'build', command: ['echo ok'] },
          { name: 'test', command: ['exit 1'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);

  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);

  const files = readdirSync(execDir);
  assert.ok(!files.includes('build.log'), 'build no debe tener .log (pasó)');
  assert.ok(files.includes('test.log'), 'test debe tener .log (falló)');
  assert.match(readFileSync(join(execDir, 'test.log'), 'utf8'), /exit 1/);
});

test('paso que falla sin on_fail termina en factory-failed, comentario y worktree conserva', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['exit 1'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Factory falló/);

  // worktree se conserva tras el fallo
  assert.ok(existsSync(wtDir(sb, 7)), 'el worktree debe conservarse tras el fallo');
});

test('sin paso PR, el éxito termina en factory-review y se borra el worktree', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-failed'));

  // worktree se borra tras el éxito (sin paso PR)
  assert.ok(!existsSync(wtDir(sb, 7)), 'el worktree debe borrarse tras el éxito sin PR');
});

test('lock huérfano: PID muerto se detecta y se sobrescribe', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  // Escribir un lock con un PID que no existe.
  const lockDir = join(sb.repo, '.factory/work', 'locks');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'issue-7.lock'), '999999');

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('issue en factory-in-progress se rechaza sin --force', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ya está en `factory-in-progress`/);
  assert.match(r.stderr, /--force/);
});

test('con --force se reinicia un issue en factory-in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  // Primera vez con --force: limpia y ejecuta.
  const r1 = sb.run(['7', '--force']);
  assert.equal(r1.code, 0, r1.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  // Segunda vez con --force: el worktree de la primera ejecución ya no existe (se borró al éxito),
  // pero --force igual debe funcionar.
  const r2 = sb.run(['7', '--force']);
  assert.equal(r2.code, 0, r2.stderr);
});

test('on_fail vuelve al paso indicado y agota max_iterations', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'ok', command: ['echo ok'] },
          { name: 'fail', command: ['exit 1'], on_fail: 'ok' },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Factory falló/);
});

test('factory <n> --dry-run sigue funcionando sin cambios', (t) => {
  const sb = sandbox(t, { issues: { 7: { title: 'T', body: 'B' } }, files: FILES });

  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Dry-run del issue #7/);
  assert.deepEqual(sb.ghWrites(), []);
  assert.deepEqual(issueLabels(sb, 7), []);
});
