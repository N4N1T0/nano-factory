import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sandbox } from './helpers/sandbox.mjs';

test('sin argumentos muestra el uso y sale con 1', (t) => {
  const r = sandbox(t).run([]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /Uso:/);
});

test('help muestra el uso y sale con 0', (t) => {
  const r = sandbox(t).run(['help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /factory <número> --dry-run/);
});

test('comando desconocido falla', (t) => {
  const r = sandbox(t).run(['deploy']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Comando desconocido: deploy/);
});

test('flag desconocido con un número falla', (t) => {
  const r = sandbox(t).run(['3', '--yolo']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Argumentos no válidos: --yolo/);
});

test('los comandos pendientes lo dicen sin tocar nada', (t) => {
  const sb = sandbox(t);
  for (const cmd of ['init', 'start', 'stop', 'run', 'labels']) {
    const r = sb.run([cmd]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /aún no está implementado/);
  }
  assert.deepEqual(sb.ghCalls(), []);
});
