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

for (const args of [
  ['--limit'],
  ['--limit='],
  ['--limit', '0'],
  ['--limit', '-1'],
  ['--limit=1.5'],
  ['--limit', 'two'],
]) {
  test(`run ${args.join(' ')} fails with the usage before touching GitHub`, (t) => {
    const sb = sandbox(t, {
      issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
    });
    const r = sb.run(['run', ...args]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--limit needs an integer of 1 or more/);
    assert.match(r.stderr, /factory run \[--limit <N>\]/);
    assert.deepEqual(sb.ghCalls(), []);
  });
}
