import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sandbox } from './helpers/sandbox.mjs';

const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
const INSTALL = ['install', '-g', 'nano-factory@latest'];

for (const flag of ['--version', '-v']) {
  test(`${flag} prints only the version, without factory.yaml or npm`, (t) => {
    const s = sandbox(t, { config: null });
    const r = s.run([flag]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, `${VERSION}\n`);
    assert.deepEqual(s.npmCalls(), []);
  });
}

test('update on the latest version installs nothing', (t) => {
  const s = sandbox(t, { config: null });
  s.env.FAKE_NPM_LATEST = VERSION;
  const r = s.run(['update']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, new RegExp(`already up to date \\(${VERSION}\\)`));
  assert.deepEqual(s.npmCalls(), [['view', 'nano-factory', 'version']]);
});

test('update --dry-run with a newer version shows the command and installs nothing', (t) => {
  const s = sandbox(t, { config: null });
  s.env.FAKE_NPM_LATEST = '99.0.0';
  const r = s.run(['update', '--dry-run']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, new RegExp(`${VERSION} → 99\\.0\\.0`));
  assert.match(r.stdout, /npm install -g nano-factory@latest/);
  assert.deepEqual(s.npmCalls(), [['view', 'nano-factory', 'version']]);
});

test('update with a newer version installs it globally and asks to restart daemons', (t) => {
  const s = sandbox(t, { config: null });
  s.env.FAKE_NPM_LATEST = '99.0.0';
  const r = s.run(['update']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, new RegExp(`updated ${VERSION} → 99\\.0\\.0`));
  assert.match(r.stdout, /restart running daemons: factory stop && factory start/);
  assert.deepEqual(s.npmCalls(), [['view', 'nano-factory', 'version'], INSTALL]);
});

test('update passes through npm stderr and exit code when the install fails', (t) => {
  const s = sandbox(t, { config: null });
  s.env.FAKE_NPM_LATEST = '99.0.0';
  s.env.FAKE_NPM_INSTALL_EXIT = '243';
  const r = s.run(['update']);
  assert.equal(r.code, 243);
  assert.match(r.stderr, /npm ERR! fake install failure/);
  assert.doesNotMatch(r.stdout, /updated/);
});

test('update rejects unknown arguments', (t) => {
  const r = sandbox(t, { config: null }).run(['update', '--yolo']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Invalid arguments: --yolo/);
});
