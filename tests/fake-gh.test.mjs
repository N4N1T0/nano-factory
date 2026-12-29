// The fake `gh` must behave like the real `gh` in what it validates: it rejects
// the flags and --json fields that the real CLI does not accept. That way a test that
// passes with the fake also passes with `gh`. See tests/fixtures/regenerate-gh.mjs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'gh.mjs');

// Runs the fake directly with a temporary state and returns the exit code, output and final state.
function fakeGh(estado, args) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const file = join(dir, 'gh-state.json');
  writeFileSync(file, JSON.stringify(estado));
  try {
    const r = spawnSync(process.execPath, [FAKE, ...args], {
      env: { ...process.env, FAKE_GH_STATE: file },
      encoding: 'utf8',
    });
    return {
      code: r.status,
      stdout: r.stdout,
      stderr: r.stderr,
      state: JSON.parse(readFileSync(file, 'utf8')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CREAR = [
  'pr',
  'create',
  '--title',
  'T',
  '--body',
  'B',
  '--base',
  'main',
  '--head',
  'acme:factory/issue-7',
  '-R',
  'acme/widgets',
];

test('pr create with --json fails like the real gh and does not create the PR', () => {
  const r = fakeGh({}, [...CREAR, '--json', 'number,url']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown flag: --json/);
  assert.equal(r.state.pulls, undefined);
});

test('pr create accepts --reviewer and returns the PR URL', () => {
  const r = fakeGh({}, [...CREAR, '--reviewer', '@claude']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'https://github.com/acme/widgets/pull/1');
});

test('pr edit with --reviewer fails: the real gh only accepts --add-reviewer', () => {
  const pulls = [
    { number: 3, title: 'T', body: 'B', url: 'https://github.com/acme/widgets/pull/3' },
  ];
  const r = fakeGh({ pulls }, ['pr', 'edit', '3', '--reviewer', '@claude', '-R', 'acme/widgets']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown flag: --reviewer/);
});

test('pr edit accepts --add-reviewer', () => {
  const pulls = [
    { number: 3, title: 'T', body: 'B', url: 'https://github.com/acme/widgets/pull/3' },
  ];
  const r = fakeGh({ pulls }, [
    'pr',
    'edit',
    '3',
    '--add-reviewer',
    '@claude',
    '-R',
    'acme/widgets',
  ]);
  assert.equal(r.code, 0, r.stderr);
});

test('pr view with a --json field that gh does not have fails', () => {
  const pulls = [{ number: 3, url: 'https://github.com/acme/widgets/pull/3' }];
  const r = fakeGh({ pulls }, ['pr', 'view', '3', '--json', 'number,campoInventado']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Unknown JSON field: "campoInventado"/);
});

test('issue view with valid --json fields works', () => {
  const issues = { 7: { title: 'T', body: 'B' } };
  const r = fakeGh({ issues }, [
    'issue',
    'view',
    '7',
    '-R',
    'acme/widgets',
    '--json',
    'number,title',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { number: 7, title: 'T' });
});

test('a flag value can start with a dash, and the --flag=value form is valid', () => {
  const r = fakeGh({}, [...CREAR, '--body=- list', '--draft']);
  assert.equal(r.code, 0, r.stderr);
});

test('a value that looks like a flag is not validated as a flag', () => {
  const r = fakeGh({}, [...CREAR, '--body', '--reviewer']);
  assert.equal(r.code, 0, r.stderr);
});

test('a subcommand outside the snapshot fails, even if it has no flags', () => {
  const r = fakeGh({}, ['pr', 'merge', '7', '-R', 'acme/widgets']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /subcommand outside the contract/);
});

test('collaborators/{login}/permission maps roles to the legacy levels of GitHub', () => {
  const estado = {
    collaborators: ['ann', 'mia', 'tri', 'wen'],
    roles: { ann: 'admin', mia: 'maintain', tri: 'triage' },
  };
  const level = (login) => {
    const r = fakeGh(estado, ['api', `repos/acme/widgets/collaborators/${login}/permission`]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout).permission;
  };
  // A collaborator without a declared role has write; anyone else reads a public repo.
  assert.deepEqual(['ann', 'mia', 'tri', 'wen', 'who'].map(level), [
    'admin',
    'write',
    'read',
    'write',
    'read',
  ]);
});

test('api returns one page of events unless --paginate is given', () => {
  const events = Array.from({ length: 45 }, (_, i) => ({ event: 'closed', id: i }));
  const issues = { 7: { title: 'T', events } };
  const path = 'repos/acme/widgets/issues/7/events';
  const first = fakeGh({ issues }, ['api', path]);
  const all = fakeGh({ issues }, ['api', path, '--paginate', '--slurp']);
  assert.equal(JSON.parse(first.stdout).length, 30);
  assert.deepEqual(
    JSON.parse(all.stdout).map((page) => page.length),
    [30, 15],
  );
});
