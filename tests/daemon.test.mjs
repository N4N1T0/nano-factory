import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_FILES,
  BASE_CONFIG,
  esperarFin,
  GITATTRIBUTES,
  pidDelDaemon,
  sandbox,
  TEMPLATE,
} from './helpers/sandbox.mjs';

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

test('factory start con preflight fallido sale con 1 y no crea PID', (t) => {
  const sb = sandbox(t, {
    files: FILES,
    repo: { permissions: { push: false } },
  });

  const r = sb.run(['start']);

  assert.equal(r.code, 1, r.stderr);
  assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.pid')));
  assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.log')));
});

test('factory start con preflight correcto crea PID y log', async (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  try {
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(join(sb.repo, '.factory', 'factory.pid')));
    assert.ok(existsSync(join(sb.repo, '.factory', 'factory.log')));
    assert.ok(pid > 0, `PID inválido: ${pid}`);
  } finally {
    // Se para aunque falle una aserción, y no se sigue hasta que el daemon ha muerto.
    sb.run(['stop']);
    await esperarFin(pid);
  }
});

test('factory stop borra el PID y detiene el proceso', async (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r1 = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  try {
    assert.equal(r1.code, 0, r1.stderr);
    assert.ok(existsSync(join(sb.repo, '.factory', 'factory.pid')));

    const r2 = sb.run(['stop']);
    assert.equal(r2.code, 0, r2.stderr);
    assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.pid')));
  } finally {
    // Si una aserción falló antes del `stop`, el daemon sigue vivo: se para y se espera.
    sb.run(['stop']);
    await esperarFin(pid);
  }
});

test('factory start sin PID previo: stop no falla', (t) => {
  const sb = sandbox(t, { files: FILES });

  const r = sb.run(['stop']);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /No hay PID de daemon guardado/);
});

function comentarios(sb) {
  return (sb.ghState().issues[7].comments ?? []).map((c) => c.body);
}

test('el daemon rechaza un issue con PR abierta: factory-failed y comentario', async (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
    files: FILES,
    pulls: [
      {
        number: 3,
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  try {
    assert.equal(r.code, 0, r.stderr);
    for (let i = 0; i < 100; i++) {
      if (comentarios(sb).some((b) => /ya tiene una PR abierta/.test(b))) break;
      await new Promise((ok) => setTimeout(ok, 200));
    }
    const issue = sb.ghState().issues[7];
    assert.deepEqual(
      issue.labels.map((l) => l.name),
      ['factory-failed'],
    );
    assert.ok(comentarios(sb).some((b) => /ya tiene una PR abierta/.test(b)));
  } finally {
    sb.run(['stop']);
    await esperarFin(pid);
  }
});
