import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_FILES, BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const ISSUE = { 7: { title: 'Añadir botón de exportar', body: 'Exportar a CSV.' } };

test('dry-run muestra el issue, el pipeline, la plantilla, las menciones y el preflight sin escribir', (t) => {
  const sb = sandbox(t, { issues: ISSUE, files: CLEAN_FILES });

  const r = sb.run(['7', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Dry-run del issue #7: Añadir botón de exportar/);
  assert.match(r.stdout, /Rama: factory\/issue-7/);
  assert.match(r.stdout, /triage\s+agent triage/);
  assert.match(r.stdout, /review\s+agent review\s+\[on_fail → implement\]/);
  assert.match(r.stdout, /gates\s+command: npm test\s+\[on_fail → implement\]/);
  assert.match(r.stdout, /ship\s+agent ship\s+\[abre la PR\]/);
  assert.match(r.stdout, /\| ## Qué cambia/);
  assert.match(r.stdout, /Menciones \(pr\.reviewers\):/);
  assert.match(r.stdout, /Entrega de la PR \(contexto que recibirá ship\):/);
  assert.match(r.stdout, /gh autenticado como tester/);
  assert.match(r.stdout, /Resultado: sin fallos/);
  assert.match(r.stdout, /no se ha cambiado nada/);
  assert.deepEqual(sb.ghWrites(), []);
  assert.deepEqual(sb.claudeCalls(), []);
  assert.equal(sb.git('status', '--porcelain').trim(), '');
  assert.equal(sb.git('worktree', 'list').trim().split('\n').length, 1);
});

test('dry-run muestra setup, timeouts y pasos propios', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        step_timeout_minutes: 20,
        setup: ['npm ci'],
        steps: [
          { name: 'implement', agent: 'implement' },
          {
            name: 'gates',
            command: ['npm test', 'npm run lint'],
            on_fail: 'implement',
            timeout_minutes: 5,
          },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
  });
  const r = sb.run(['7', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Setup: npm ci/);
  assert.match(r.stdout, /max_iterations: 2, timeout por defecto: 20 min/);
  assert.match(
    r.stdout,
    /gates\s+command: npm test && npm run lint\s+\[on_fail → implement, timeout 5 min\]/,
  );
  assert.doesNotMatch(r.stdout, /triage/);
});

test('dry-run falla si falta la plantilla de PR en la rama base', (t) => {
  const sb = sandbox(t, { issues: ISSUE, files: AGENT_FILES });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /falta la plantilla de PR \.factory\/pr-template\.md en la rama base/);
  assert.match(r.stdout, /Plantilla de PR: no existe \.factory\/pr-template\.md/);
});

test('dry-run falla con un issue que no existe', (t) => {
  const sb = sandbox(t, { issues: ISSUE });
  const r = sb.run(['99', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Could not resolve to an issue/);
});

test('sin factory.yaml pide ejecutar init', (t) => {
  const sb = sandbox(t, { config: null, issues: ISSUE });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no existe factory\.yaml.*factory init/);
  assert.deepEqual(sb.ghCalls(), []);
});

test('dry-run muestra las menciones explícitas con su origen', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { ...BASE_CONFIG, pr: { reviewers: ['@claude', '@copilot'] } },
    users: ['tester', 'claude', 'copilot'],
    collaborators: ['tester', 'claude', 'copilot'],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@claude\s+← pr\.reviewers/);
  assert.match(r.stdout, /@copilot\s+← pr\.reviewers/);
  assert.match(r.stdout, /menciones: @claude, @copilot/);
});
