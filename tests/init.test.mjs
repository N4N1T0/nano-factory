import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { sandbox } from './helpers/sandbox.mjs';

const BASE = { config: null, issues: {} };

function lee(sb, ruta) {
  return readFileSync(join(sb.repo, ruta), 'utf8');
}

function plantillaAgente(nombre) {
  return readFileSync(new URL(`../templates/agents/${nombre}.md`, import.meta.url), 'utf8');
}

function pasos(cfg) {
  return cfg.pipeline.steps;
}

test('factory init por banderas crea la configuración completa', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test, npm run lint',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /factory init listo/);

  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/widgets');
  assert.equal(cfg.harness, 'claude');
  assert.deepEqual(cfg.pipeline.setup, ['npm ci']);
  const gates = pasos(cfg).find((s) => s.name === 'gates');
  assert.deepEqual(gates.command, ['npm test', 'npm run lint']);
  assert.equal(gates.on_fail, 'implement');
  const ship = pasos(cfg).find((s) => s.name === 'ship');
  assert.equal(ship.pr, true);
  assert.equal(ship.agent, 'ship');

  assert.match(lee(sb, '.claude/agents/triage.md'), /name: triage/);
  assert.match(lee(sb, '.claude/agents/review.md'), /tools: Read, Glob, Grep/);

  const plantilla = lee(sb, '.factory/pr-template.md');
  assert.match(plantilla, /Closes #<N>/);

  const gitignore = lee(sb, '.gitignore');
  assert.match(gitignore, /\.factory\/\*/);
  assert.match(gitignore, /!\.factory\/pr-template\.md/);

  const labels = sb.ghState().labels.map((l) => l.name);
  assert.ok(labels.includes('factory-ready'));
  assert.ok(labels.includes('factory-in-progress'));
  assert.ok(labels.includes('factory-needs-info'));
  assert.ok(labels.includes('factory-review'));
  assert.ok(labels.includes('factory-failed'));
});

test('factory init interactivo lee respuestas del stdin', (t) => {
  const sb = sandbox(t, BASE);
  const input = 'claude\nacme/widgets\nnpm ci\nnpm test, npm run lint\n';
  const r = sb.run(['init'], { input });
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/widgets');
  assert.equal(cfg.harness, 'claude');
  assert.deepEqual(cfg.pipeline.setup, ['npm ci']);
});

test('factory init --agents rechaza una carpeta distinta de la del harness', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test',
    '--agents',
    'agentes/mi-factory',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--agents solo admite \.claude\/agents/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('sin setup ni gates el factory.yaml generado es válido para factory', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.pipeline.setup, undefined);
  assert.ok(!cfg.pipeline.steps.some((s) => s.name === 'gates'));
  assert.equal(sb.run(['labels', '--dry-run']).code, 0);
});

test('en un repo configurado, init sin --force crea solo lo que falta', (t) => {
  const yaml = 'repo: acme/widgets\n# mi configuración\n';
  const sb = sandbox(t, {
    config: yaml,
    issues: {},
    files: { '.claude/agents/triage.md': plantillaAgente('triage') },
  });
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, 'factory.yaml'), yaml);
  assert.equal(lee(sb, '.claude/agents/triage.md'), plantillaAgente('triage'));
  assert.equal(lee(sb, '.claude/agents/research.md'), plantillaAgente('research'));
  assert.equal(lee(sb, '.gitattributes'), '* text=auto eol=lf\n');
  const commitear = r.stdout.split('Luego')[0];
  assert.match(commitear, /- \.claude\/agents\/research\.md/);
  assert.match(commitear, /- \.gitattributes/);
  assert.doesNotMatch(commitear, /factory\.yaml|triage\.md/);
  assert.doesNotMatch(r.stdout, /Difieren/);
  assert.ok(sb.ghState().labels.some((l) => l.name === 'factory-ready'));
});

test('en un repo configurado, un agente modificado no se toca y se lista como distinto', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'acme/widgets' },
    issues: {},
    files: { '.claude/agents/triage.md': 'MIO\n', '.gitattributes': '*.png binary\n' },
  });
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.claude/agents/triage.md'), 'MIO\n');
  assert.equal(lee(sb, '.gitattributes'), '*.png binary\n');
  const difieren = r.stdout.match(/^Difieren de la plantilla.*$/m)?.[0] ?? '';
  assert.match(difieren, /--force/);
  assert.match(difieren, /\.claude\/agents\/triage\.md/);
  assert.match(difieren, /\.gitattributes/);
  assert.doesNotMatch(difieren, /research\.md|settings\.json|pr-template/);
});

test('en un repo configurado, settings.json se compara con los gates de factory.yaml', (t) => {
  const sb = sandbox(t, {
    config: {
      repo: 'acme/widgets',
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'gates', command: ['npm test'], on_fail: 'implement' },
        ],
      },
    },
    issues: {},
  });
  assert.equal(sb.run(['init']).code, 0);
  const { permissions } = JSON.parse(lee(sb, '.claude/settings.json'));
  assert.ok(permissions.allow.includes('Bash(npm test:*)'));
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Difieren/);
});

test('en un repo configurado, init sin --force rechaza las banderas de configuración', (t) => {
  const sb = sandbox(t, { config: { repo: 'acme/widgets' }, issues: {} });
  const r = sb.run(['init', '--repo', 'otro/repo']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Ya existe factory\.yaml.*--force/);
  assert.deepEqual(sb.ghWrites(), []);
});

test('factory init --force sobrescribe configuración existente', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'viejo/repo' },
    issues: {},
    files: { '.claude/agents/triage.md': 'MIO\n' },
  });
  const r = sb.run([
    'init',
    '--force',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/widgets');
  assert.equal(lee(sb, '.claude/agents/triage.md'), plantillaAgente('triage'));
});

test('factory init rechaza repo inválido', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(['init', '--harness', 'claude', '--repo', 'no-valido']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Repo inválido/);
});

test('settings.json permite los gates y deniega push, commit y gh', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const { permissions } = JSON.parse(lee(sb, '.claude/settings.json'));
  assert.ok(permissions.allow.includes('Bash(npm test:*)'));
  // Git de solo lectura para que review pueda comprobar el alcance del diff.
  for (const cmd of ['git diff', 'git status', 'git log', 'git show']) {
    assert.ok(permissions.allow.includes(`Bash(${cmd}:*)`), `falta ${cmd} en allow`);
  }
  // review solo puede usar git de lectura: nada de Bash sin restringir en su tools:.
  const reviewTools = lee(sb, '.claude/agents/review.md').match(/^tools: (.*)$/m)[1];
  assert.ok(reviewTools.includes('Bash(git diff:*)'));
  assert.ok(!/(^|,\s*)Bash\s*(,|$)/.test(reviewTools), 'review no debe tener Bash sin restringir');
  assert.ok(permissions.deny.includes('Bash(git commit:*)'));
  assert.ok(permissions.deny.includes('Bash(git push:*)'));
  assert.ok(permissions.deny.includes('Bash(gh:*)'));
});

test('factory init rechaza un harness desconocido', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'cursor',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Harness desconocido: cursor/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('sin --force no sobrescribe agentes, plantilla ni settings ya existentes', (t) => {
  const sb = sandbox(t, {
    config: null,
    issues: {},
    files: {
      '.claude/agents/triage.md': 'MIO\n',
      '.factory/pr-template.md': 'MI PLANTILLA\n',
    },
  });
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.claude/agents/triage.md'), 'MIO\n');
  assert.equal(lee(sb, '.factory/pr-template.md'), 'MI PLANTILLA\n');
  assert.match(r.stdout, /no se han tocado/);
  assert.match(r.stdout, /\.claude\/agents\/triage\.md/);
});

test('--skills DIR copia las skills a .claude/skills', (t) => {
  const sb = sandbox(t, {
    config: null,
    issues: {},
    files: { 'mis-skills/demo/SKILL.md': 'skill demo\n' },
  });
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
    '--skills',
    'mis-skills',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.claude/skills/demo/SKILL.md'), 'skill demo\n');
});

test('factory init copia por defecto las skills del paquete con su aviso de licencia', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  for (const skill of ['code-review', 'research', 'implement', 'tdd', 'pr']) {
    assert.match(lee(sb, `.claude/skills/${skill}/SKILL.md`), /^---\nname: /m);
  }
  assert.match(lee(sb, '.claude/skills/tdd/tests.md'), /\S/);
  assert.match(lee(sb, '.claude/skills/NOTICE.md'), /MIT License/);
});

test('el agente review pide la skill code-review y no lanza sub-agentes', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const review = lee(sb, '.claude/agents/review.md');
  assert.match(review, /skill `code-review`/);
  assert.match(review, /No tienes herramienta para lanzar agentes/);
  assert.match(review, /origin\/<base>/);
});

const INIT_FLAGS = [
  'init',
  '--harness',
  'claude',
  '--repo',
  'acme/widgets',
  '--setup',
  '',
  '--gates',
  '',
];

test('factory init escribe .gitattributes con fin de línea LF y lo lista para commitear', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(INIT_FLAGS);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.gitattributes'), '* text=auto eol=lf\n');
  assert.match(r.stdout, /- \.gitattributes/);
});

test('sin --force no sobrescribe un .gitattributes distinto', (t) => {
  const sb = sandbox(t, { ...BASE, files: { '.gitattributes': '*.png binary\n' } });
  const r = sb.run(INIT_FLAGS);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.gitattributes'), '*.png binary\n');
  assert.match(r.stdout, /no se han tocado.*\.gitattributes/);
});

test('con .gitattributes en la base, un clon con core.autocrlf=true deja los ficheros en LF', (t) => {
  // Regresión de la PR #2 del repo de prueba: en Windows, core.autocrlf=true escribía CRLF en el worktree.
  const sb = sandbox(t, BASE);
  assert.equal(sb.run(INIT_FLAGS).code, 0);
  sb.git('add', '-A');
  sb.git('commit', '-q', '-m', 'factory init');
  sb.git('push', '-q', 'origin', 'main');

  const clon = join(sb.dir, 'clon');
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=true', sb.origin, clon]);
  const eol = execFileSync('git', ['ls-files', '--eol', 'README.md'], {
    cwd: clon,
    encoding: 'utf8',
  });
  assert.match(eol, /i\/lf\s+w\/lf\s+attr\/text=auto eol=lf\s+README\.md/);
});
