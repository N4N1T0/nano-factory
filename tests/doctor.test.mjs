import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const ISSUE = { 7: { title: 'x' } };

test('preflight falla sin permiso de push', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    repo: { permissions: { push: false } },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /sin permiso de push a acme\/widgets/);
});

test('preflight falla si la rama base no existe', (t) => {
  const sb = sandbox(t, { issues: ISSUE, files: CLEAN_FILES, branches: ['master'] });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /la rama base main no existe/);
});

test('preflight falla si falta .gitattributes en la rama base', (t) => {
  const files = { ...CLEAN_FILES };
  delete files['.gitattributes'];
  const sb = sandbox(t, { issues: ISSUE, files });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /falta \.gitattributes en la rama base/);
});

test('preflight falla si .gitattributes existe pero no fija eol=lf ni text=auto', (t) => {
  // Un .gitattributes previo del repo: init no lo sobrescribe sin --force, así que la regla no se aplica.
  const files = { ...CLEAN_FILES, '.gitattributes': '*.png binary\n' };
  const sb = sandbox(t, { issues: ISSUE, files });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /\.gitattributes en la rama base no fija eol=lf y text=auto/);
  assert.match(r.stdout, /\* text=auto eol=lf/);
  assert.match(r.stdout, /al principio del fichero/);
  assert.match(r.stdout, /haz commit de \.gitattributes/);
});

test('preflight avisa si faltan labels pero no falla', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    labels: [{ name: 'factory-ready', color: '0e8a16', description: 'x' }],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /faltan labels: factory-in-progress/);
  assert.match(r.stdout, /Resultado: sin fallos, 1 aviso/);
});

test('preflight falla si falta un archivo de agente', (t) => {
  const files = { ...CLEAN_FILES };
  delete files['.claude/agents/ship.md'];
  const sb = sandbox(t, { issues: ISSUE, files });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /faltan agentes en la rama base: \.claude\/agents\/ship\.md/);
});

test('mención que no es usuario sale como aviso (posible app)', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { repo: 'acme/widgets', pr: { reviewers: ['@claude'] } },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@claude: no es un usuario \(¿app o bot\?\)/);
});

test('mención usuario pero no colaborador avisa', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { repo: 'acme/widgets', pr: { reviewers: ['@alice'] } },
    users: ['tester', 'alice'],
    collaborators: ['tester'],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@alice: no es colaborador de acme\/widgets/);
});

test('mención usuario y colaborador sale ok', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { repo: 'acme/widgets', pr: { reviewers: ['@alice'] } },
    users: ['tester', 'alice'],
    collaborators: ['tester', 'alice'],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@alice: usuario y colaborador/);
});

test('reviewers auto detecta bots de .github/workflows', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: {
      ...CLEAN_FILES,
      '.github/workflows/ci.yml': 'on: [push]\n# reviewed by @github-actions[bot]\n',
    },
    config: { repo: 'acme/widgets', pr: { reviewers: 'auto' } },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@github-actions\[bot\]\s+← \.github\/workflows\/ci\.yml/);
});
