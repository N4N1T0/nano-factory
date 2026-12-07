import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sandbox } from './helpers/sandbox.mjs';

test('no arguments shows the usage and exits with 1', (t) => {
  const r = sandbox(t).run([]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /Usage:/);
});

test('help shows the usage and exits with 0', (t) => {
  const r = sandbox(t).run(['help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /factory <number> --dry-run/);
});

test('an unknown command fails', (t) => {
  const r = sandbox(t).run(['deploy']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Unknown command: deploy/);
});

test('an unknown flag with a number fails', (t) => {
  const r = sandbox(t).run(['3', '--yolo']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Invalid arguments: --yolo/);
});
