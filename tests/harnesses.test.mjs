// Adaptadores `codex` y `custom` (sin verificar): mismo contrato que `claude`,
// vistos desde el proceso `factory` (tests/README.md).

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { BASE_CONFIG, estaVivo, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';

const FAKE_CUSTOM = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'custom-agent.mjs');
const FAKE_HIJO = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'hijo-lento.mjs');

// Un único paso de agente `build`, con su agente en la carpeta de codex.
const CODEX_FILES = {
  '.codex/agents/build.md': 'AGENTE build\n',
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

function lee(sb, ruta) {
  return readFileSync(join(sb.repo, ruta), 'utf8');
}

function issueLabels(sb, number) {
  return (sb.ghState().issues?.[number]?.labels ?? []).map((l) => l.name);
}

// Directorio de la única ejecución del issue.
function execDirOf(sb, number) {
  const base = join(sb.repo, '.factory/work', 'executions', String(number));
  const [stamp] = readdirSync(base);
  return join(base, stamp);
}

// --- init -----------------------------------------------------------------

test('init --harness codex crea los agentes en .codex/agents y avisa de que no está verificado', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const r = sb.run([
    'init',
    '--harness',
    'codex',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /codex.*sin verificar/);

  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.harness, 'codex');
  assert.match(lee(sb, '.codex/agents/triage.md'), /name: triage/);
  assert.equal(existsSync(join(sb.repo, '.claude')), false, 'codex no genera permisos de Claude');
});

test('init --harness custom guarda la plantilla de comando en factory.yaml', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const plantilla = 'mi-agente --agente {agent} --prompt {prompt_file}';
  const r = sb.run([
    'init',
    '--harness',
    'custom',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
    '--command',
    plantilla,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /custom.*sin verificar/);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.harness, 'custom');
  assert.equal(cfg.harness_command, plantilla);
});

test('init --harness custom rechaza una plantilla sin {prompt_file}', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const r = sb.run([
    'init',
    '--harness',
    'custom',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
    '--command',
    'mi-agente {agent}',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\{prompt_file\}/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('init --harness custom sin plantilla falla en vez de escribir una configuración incompleta', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const r = sb.run([
    'init',
    '--harness',
    'custom',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /plantilla de comando/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

// --- config ---------------------------------------------------------------

test('factory rechaza harness custom sin harness_command', (t) => {
  const sb = sandbox(t, { config: { ...BASE_CONFIG, harness: 'custom' }, issues: {} });
  const r = sb.run(['labels', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /harness_command/);
});

test('factory rechaza harness_command con un harness distinto de custom', (t) => {
  const sb = sandbox(t, {
    config: { ...BASE_CONFIG, harness: 'claude', harness_command: 'x {prompt_file}' },
    issues: {},
  });
  const r = sb.run(['labels', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /harness_command.*solo.*custom/);
});

test('un agente custom que supera el timeout termina el paso como fallo y no bloquea', (t) => {
  // El hijo anota su PID, escribe un marcador a los 4 s y sigue vivo 30 s. El timeout es de
  // ~1,2 s: la factory debe matar al hijo. Entonces no hay marcador y el hijo está muerto.
  // Si la factory esperase al hijo, el marcador aparecería; si lo dejase vivo sin esperar,
  // el hijo seguiría vivo. El margen (4 s frente a 1,2 s) absorbe la latencia bajo carga.
  // No se mide el tiempo total: depende de la carga de la máquina, el comportamiento no.
  const sb = sandbox(t, {
    config: {
      ...BASE_CONFIG,
      harness: 'custom',
      harness_command: `node "${FAKE_HIJO}" {agent} {prompt_file}`,
      pipeline: { steps: [{ name: 'build', agent: 'build', timeout_minutes: 0.02 }] },
    },
    issues: { 7: { title: 'T', body: 'B' } },
    files: { '.factory/pr-template.md': TEMPLATE, '.gitattributes': GITATTRIBUTES },
  });
  const marcador = join(sb.dir, 'hijo-sigue-vivo.txt');
  const pidFile = join(sb.dir, 'pid-hijo.txt');
  sb.env.MARCADOR_HIJO = marcador;
  sb.env.PID_HIJO = pidFile;
  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.equal(existsSync(marcador), false, 'el hijo no debe escribir tras el timeout');
  // Si el hijo llegó a anotar su PID, debe estar muerto. Sin fichero, la factory lo mató antes.
  const pidHijo = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
  assert.equal(estaVivo(pidHijo), false, 'el hijo no debe seguir vivo tras el timeout');
});

// --- dry-run y preflight --------------------------------------------------

test('dry-run avisa de que el harness codex no está verificado', (t) => {
  const sb = sandbox(t, {
    config: { ...BASE_CONFIG, harness: 'codex' },
    issues: { 7: { title: 'T', body: 'B' } },
    files: CODEX_FILES,
  });
  const r = sb.run(['7', '--dry-run']);
  assert.match(r.stdout, /codex.*sin verificar/);
  assert.match(r.stdout, /⚠/);
});

test('dry-run no avisa de harness sin verificar con claude', (t) => {
  const sb = sandbox(t, {
    config: { ...BASE_CONFIG, harness: 'claude' },
    issues: { 7: { title: 'T', body: 'B' } },
    files: {
      '.claude/agents/build.md': 'x\n',
      '.factory/pr-template.md': TEMPLATE,
      '.gitattributes': GITATTRIBUTES,
    },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.doesNotMatch(r.stdout, /sin verificar/);
});

// --- ejecución de pasos ---------------------------------------------------

test('codex recibe agente y prompt concatenados por stdin y llama a `codex exec -`', (t) => {
  const sb = sandbox(t, {
    config: {
      ...BASE_CONFIG,
      harness: 'codex',
      pipeline: { steps: [{ name: 'build', agent: 'build' }] },
    },
    issues: { 7: { title: 'Título del issue', body: 'Cuerpo' } },
    files: CODEX_FILES,
  });
  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const calls = sb.codexCalls();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['exec', '-']);
  const { stdin } = calls[0];
  assert.ok(stdin.startsWith('AGENTE build'), 'el agente va primero');
  assert.match(stdin, /Título del issue/, 'el prompt (context.md) va después');
  assert.ok(stdin.indexOf('AGENTE build') < stdin.indexOf('Título del issue'));
});

test('custom ejecuta la plantilla con la shell, sustituye {agent} y {prompt_file} y muestra la salida sin formato', (t) => {
  const plantilla = `node "${FAKE_CUSTOM}" {agent} {prompt_file}`;
  const sb = sandbox(t, {
    config: {
      ...BASE_CONFIG,
      harness: 'custom',
      harness_command: plantilla,
      pipeline: { steps: [{ name: 'build', agent: 'build' }] },
    },
    issues: { 7: { title: 'T', body: 'B' } },
    files: { '.factory/pr-template.md': TEMPLATE, '.gitattributes': GITATTRIBUTES },
  });
  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  // Sin formateador: la línea llega tal cual, con el prefijo del paso.
  assert.match(r.stdout, /#7 \[build\] custom: build .*context\.md/);
  assert.ok(existsSync(join(execDirOf(sb, 7), 'build.json')));
});
