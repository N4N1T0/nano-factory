import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_FILES, BASE_CONFIG, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';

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

test('factory start con preflight correcto crea PID y log', (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r = sb.run(['start']);

  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(sb.repo, '.factory', 'factory.pid')));
  assert.ok(existsSync(join(sb.repo, '.factory', 'factory.log')));

  const pid = Number(readFileSync(join(sb.repo, '.factory', 'factory.pid'), 'utf8').trim());
  assert.ok(pid > 0, `PID inválido: ${pid}`);

  sb.run(['stop']);
});

test('factory stop borra el PID y detiene el proceso', (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r1 = sb.run(['start']);
  assert.equal(r1.code, 0, r1.stderr);
  assert.ok(existsSync(join(sb.repo, '.factory', 'factory.pid')));

  const r2 = sb.run(['stop']);
  assert.equal(r2.code, 0, r2.stderr);
  assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.pid')));
});

test('factory start sin PID previo: stop no falla', (t) => {
  const sb = sandbox(t, { files: FILES });

  const r = sb.run(['stop']);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /No hay PID de daemon guardado/);
});
