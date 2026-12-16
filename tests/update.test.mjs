import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sandbox } from './helpers/sandbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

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

test('update from a global install installs into the prefix factory runs from', (t) => {
  const s = sandbox(t, { config: null });
  const prefix = join(s.dir, 'prefix');
  const modules =
    process.platform === 'win32'
      ? join(prefix, 'node_modules')
      : join(prefix, 'lib', 'node_modules');
  const pkg = join(modules, 'nano-factory');
  mkdirSync(pkg, { recursive: true });
  for (const entry of ['package.json', 'bin', 'src', 'templates'])
    cpSync(join(ROOT, entry), join(pkg, entry), { recursive: true });
  // Resolved like Node does: a git worktree has no node_modules of its own.
  const yaml = dirname(createRequire(import.meta.url).resolve('yaml/package.json'));
  symlinkSync(yaml, join(modules, 'yaml'), 'junction');
  s.env.FAKE_NPM_LATEST = '99.0.0';

  const r = spawnSync(process.execPath, [join(pkg, 'bin', 'factory.js'), 'update'], {
    cwd: s.repo,
    env: s.env,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.npmCalls().at(-1), [
    'install',
    '-g',
    '--prefix',
    prefix,
    'nano-factory@latest',
  ]);
});
