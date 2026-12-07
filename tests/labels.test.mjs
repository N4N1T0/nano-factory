import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sandbox } from './helpers/sandbox.mjs';

test('factory labels creates only the missing ones', (t) => {
  const sb = sandbox(t, {
    labels: [{ name: 'factory-ready', color: '000000', description: 'existing' }],
  });
  const r = sb.run(['labels']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ factory-ready/);
  assert.match(r.stdout, /\+ factory-in-progress\s+\(created\)/);
  assert.match(r.stdout, /\+ factory-failed\s+\(created\)/);

  const writes = sb.ghWrites();
  assert.deepEqual(
    writes.map((w) => w[2]),
    ['factory-in-progress', 'factory-needs-info', 'factory-review', 'factory-failed'],
  );
});

test('factory labels --dry-run lists without creating', (t) => {
  const sb = sandbox(t);
  const r = sb.run(['labels', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\+ factory-ready\s+\(would be created\)/);
  assert.match(r.stdout, /Dry-run: nothing has been changed/);
  assert.deepEqual(sb.ghWrites(), []);
});

test('the label comparison ignores case', (t) => {
  const sb = sandbox(t, {
    labels: [{ name: 'FACTORY-READY', color: '000000', description: 'existing' }],
  });
  const r = sb.run(['labels']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ factory-ready/);
  const writes = sb.ghWrites();
  assert.equal(writes.length, 4);
  assert.ok(!writes.some((w) => w[2].toLowerCase() === 'factory-ready'));
});

test('factory labels fails without factory.yaml', (t) => {
  const sb = sandbox(t, { config: null });
  const r = sb.run(['labels']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /factory\.yaml does not exist.*factory init/);
});
