import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const ISSUE = { 1: { title: 'x' } };

const steps = (...s) => ({ ...BASE_CONFIG, pipeline: { steps: s } });

const INVALID = [
  [
    'nombres de paso duplicados',
    steps({ name: 'a', agent: 'a' }, { name: 'a', agent: 'b' }),
    /paso `a`: nombre repetido/,
  ],
  [
    'on_fail hacia un paso posterior',
    steps({ name: 'a', agent: 'a', on_fail: 'b' }, { name: 'b', agent: 'b' }),
    /`on_fail` debe apuntar a un paso anterior/,
  ],
  [
    'on_fail hacia sí mismo',
    steps({ name: 'a', agent: 'a', on_fail: 'a' }),
    /`on_fail` debe apuntar a un paso anterior/,
  ],
  [
    'on_fail hacia un paso inexistente',
    steps({ name: 'a', agent: 'a' }, { name: 'b', agent: 'b', on_fail: 'zz' }),
    /`zz` no lo es/,
  ],
  [
    'dos pasos con pr: true',
    steps({ name: 'a', agent: 'a', pr: true }, { name: 'b', agent: 'b', pr: true }),
    /solo un paso puede tener `pr: true`/,
  ],
  [
    'pr: true en un paso command',
    steps({ name: 'a', command: ['x'], pr: true }),
    /`pr: true` solo vale en un paso `agent`/,
  ],
  [
    'agent y command a la vez',
    steps({ name: 'a', agent: 'a', command: ['x'] }),
    /tiene `agent` y `command` a la vez/,
  ],
  ['paso sin agent ni command', steps({ name: 'a' }), /necesita `agent` o `command`/],
  ['command vacío', steps({ name: 'a', command: [] }), /`command` debe ser una lista/],
  [
    'mención sin @',
    { ...BASE_CONFIG, pr: { reviewers: ['claude'] } },
    /menciones sin formato @usuario: "claude"/,
  ],
  [
    'reviewers inválido',
    { ...BASE_CONFIG, pr: { reviewers: 'todos' } },
    /`pr.reviewers` debe ser `auto`, `none`/,
  ],
  [
    'bloque agents',
    { ...BASE_CONFIG, agents: { triage: { file: 'x' } } },
    /el bloque `agents` ya no existe/,
  ],
  ['concurrency', { ...BASE_CONFIG, concurrency: 2 }, /`concurrency` ya no existe/],
  [
    'clave desconocida en un paso',
    steps({ name: 'a', agent: 'a', artifact: 'x' }),
    /clave desconocida `pipeline.steps\[0\].artifact`/,
  ],
  ['sin repo', { base: 'main' }, /`repo` es obligatorio/],
  ['harness desconocido', { ...BASE_CONFIG, harness: 'cursor' }, /`harness` debe ser uno de/],
  [
    'setup no es lista',
    { ...BASE_CONFIG, pipeline: { setup: 'npm ci' } },
    /`pipeline.setup` debe ser una lista/,
  ],
  [
    'timeout negativo',
    steps({ name: 'a', agent: 'a', timeout_minutes: -1 }),
    /`timeout_minutes` debe ser un número mayor que 0/,
  ],
  [
    'labels repetidos sin distinguir mayúsculas',
    { ...BASE_CONFIG, labels: { review: 'Factory-Ready' } },
    /repite el label de `labels.ready`/,
  ],
];

for (const [name, config, expected] of INVALID) {
  test(`config inválida: ${name}`, (t) => {
    const sb = sandbox(t, { config, issues: ISSUE });
    const r = sb.run(['1', '--dry-run']);
    assert.equal(r.code, 1, `debería fallar:\n${r.stdout}`);
    assert.match(r.stderr, /factory\.yaml no es válido/);
    assert.match(r.stderr, expected);
    assert.deepEqual(sb.ghCalls(), [], 'no debe llamar a gh con una config inválida');
  });
}

test('config inválida: lista todos los problemas a la vez', (t) => {
  const sb = sandbox(t, { config: { concurrency: 2, harness: 'x' }, issues: ISSUE });
  const r = sb.run(['1', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /`repo` es obligatorio/);
  assert.match(r.stderr, /`concurrency` ya no existe/);
  assert.match(r.stderr, /`harness` debe ser uno de/);
});

test('config inválida: YAML mal formado', (t) => {
  const sb = sandbox(t, { config: 'repo: [sin cerrar\n', issues: ISSUE });
  const r = sb.run(['1', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /YAML inválido/);
});

test('config válida: menciones entre comillas, auto y none', (t) => {
  for (const reviewers of [['@claude', '@copilot', '@renovate[bot]'], 'auto', 'none']) {
    const sb = sandbox(t, {
      config: { ...BASE_CONFIG, pr: { reviewers, draft: true } },
      issues: ISSUE,
      files: CLEAN_FILES,
    });
    const r = sb.run(['1', '--dry-run']);
    assert.equal(r.code, 0, r.stderr);
  }
});

test('config inválida: scope debe apuntar a un paso anterior y read_only ser booleano', (t) => {
  const sb = sandbox(t, {
    config: {
      repo: 'acme/widgets',
      pipeline: {
        steps: [
          { name: 'a', agent: 'a', scope: 'b' },
          { name: 'b', agent: 'b', read_only: 'si' },
        ],
      },
    },
    issues: ISSUE,
  });
  const r = sb.run(['1', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /`scope` debe apuntar a un paso anterior/);
  assert.match(r.stderr, /`read_only` debe ser true o false/);
});
