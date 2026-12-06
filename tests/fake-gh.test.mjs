// El fake de `gh` debe comportarse como el `gh` real en lo que valida: rechaza
// las flags y los campos de --json que la CLI real no admite. Así un test que
// pasa con el fake también pasa con `gh`. Ver tests/fixtures/regenerar-gh.mjs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'gh.mjs');

// Lanza el fake directamente con un estado temporal y devuelve código, salida y estado final.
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

test('pr create con --json falla como gh real y no crea la PR', () => {
  const r = fakeGh({}, [...CREAR, '--json', 'number,url']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown flag: --json/);
  assert.equal(r.state.pulls, undefined);
});

test('pr create acepta --reviewer y devuelve la URL de la PR', () => {
  const r = fakeGh({}, [...CREAR, '--reviewer', '@claude']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'https://github.com/acme/widgets/pull/1');
});

test('pr edit con --reviewer falla: gh real solo admite --add-reviewer', () => {
  const pulls = [
    { number: 3, title: 'T', body: 'B', url: 'https://github.com/acme/widgets/pull/3' },
  ];
  const r = fakeGh({ pulls }, ['pr', 'edit', '3', '--reviewer', '@claude', '-R', 'acme/widgets']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown flag: --reviewer/);
});

test('pr edit acepta --add-reviewer', () => {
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

test('pr view con un campo de --json que gh no tiene falla', () => {
  const pulls = [{ number: 3, url: 'https://github.com/acme/widgets/pull/3' }];
  const r = fakeGh({ pulls }, ['pr', 'view', '3', '--json', 'number,campoInventado']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Unknown JSON field: "campoInventado"/);
});

test('issue view con campos válidos de --json funciona', () => {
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

test('el valor de una flag puede empezar por guion y la forma --flag=valor es válida', () => {
  const r = fakeGh({}, [...CREAR, '--body=- lista', '--draft']);
  assert.equal(r.code, 0, r.stderr);
});

test('un valor que parece flag no se valida como flag', () => {
  const r = fakeGh({}, [...CREAR, '--body', '--reviewer']);
  assert.equal(r.code, 0, r.stderr);
});

test('un subcomando fuera del snapshot falla, aunque no tenga flags', () => {
  const r = fakeGh({}, ['pr', 'merge', '7', '-R', 'acme/widgets']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /subcomando fuera del contrato/);
});
