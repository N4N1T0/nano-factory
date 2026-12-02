// Wizard `factory init`: deja un repo listo para `factory start`.
// Pide harness, repo, comandos de setup y gates; escribe factory.yaml,
// copia los agentes por defecto, genera los permisos de Claude, copia la
// plantilla de PR, actualiza .gitignore y crea los labels que faltan.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

import { CONFIG_FILE, DEFAULT_LABELS } from './config.js';
import { agentDir, harness as resolver } from './harnesses/index.js';
import { ensureLabels } from './labels.js';

const PKG_ROOT = join(dirname(dirname(fileURLToPath(import.meta.url))));
const TEMPLATES_DIR = join(PKG_ROOT, 'templates');
const AGENT_TEMPLATES = join(TEMPLATES_DIR, 'agents');
const PR_TEMPLATE = join(TEMPLATES_DIR, 'pr-template.md');

const GITIGNORE_ADDITIONS = ['.factory/*', '!.factory/pr-template.md'];

const PR_TEMPLATE_DEST = '.factory/pr-template.md';

// Pasos por defecto. Los comandos de `setup` y `gates` se piden al usuario.
export function defaultSteps(gatesCommands) {
  return [
    { name: 'triage', agent: 'triage' },
    { name: 'research', agent: 'research' },
    { name: 'implement', agent: 'implement' },
    { name: 'review', agent: 'review', on_fail: 'implement' },
    ...(gatesCommands.length
      ? [{ name: 'gates', command: gatesCommands, on_fail: 'implement' }]
      : []),
    { name: 'ship', agent: 'ship', pr: true },
  ];
}

export function factoryYaml(repo, harness, setupCommands, gatesCommands) {
  return stringify({
    repo,
    base: 'main',
    poll_seconds: 60,
    workdir: '.factory/work',
    harness,
    labels: DEFAULT_LABELS,
    pipeline: {
      max_iterations: 3,
      step_timeout_minutes: 30,
      ...(setupCommands.length ? { setup: setupCommands } : {}),
      steps: defaultSteps(gatesCommands),
    },
    pr: {
      template: '.factory/pr-template.md',
      draft: false,
      reviewers: 'none',
    },
  });
}

// Único harness con soporte verificado (AGENTS.md, handoff §7.1).
const HARNESS_VERIFICADO = 'claude';

// Permisos de Claude: allow mínimo (lectura, edición y los gates) y deny explícito.
// Una ejecución desatendida no espera aprobación gracias a `--permission-prompts none` (adaptador claude).
export function claudeSettings(gatesCommands = []) {
  const allow = [
    'Read',
    'Glob',
    'Grep',
    'Edit',
    'Write',
    ...gatesCommands.map((c) => `Bash(${c}:*)`),
  ];
  const deny = [
    'git push',
    'git commit',
    'git reset',
    'git checkout',
    'git clean',
    'gh',
    'rm -rf',
    'sudo',
    'curl',
    'wget',
  ].map((c) => `Bash(${c}:*)`);
  return `${JSON.stringify({ permissions: { allow, deny } }, null, 2)}\n`;
}

// Escribe el archivo salvo que ya exista y no haya --force. Devuelve true si lo escribió.
function escribirArchivo(ruta, contenido, force) {
  if (existsSync(ruta) && !force) return false;
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, contenido);
  return true;
}

// Añade al .gitignore las líneas que falten. Idempotente.
function actualizarGitignore(cwd) {
  const file = join(cwd, '.gitignore');
  let texto = existsSync(file) ? readFileSync(file, 'utf8') : '';
  let modificado = false;
  for (const linea of GITIGNORE_ADDITIONS) {
    if (texto.split(/\r?\n/).includes(linea)) continue;
    if (texto.length && !texto.endsWith('\n')) texto += '\n';
    texto += `${linea}\n`;
    modificado = true;
  }
  if (modificado || !existsSync(file)) writeFileSync(file, texto);
  return modificado;
}

function splitCommands(texto) {
  return texto
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

function leerStdin() {
  return new Promise((resolve) => {
    const lineas = [];
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (linea) => lineas.push(linea.trim()));
    rl.on('close', () => resolve(lineas));
  });
}

export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export async function init(cwd, opts = {}) {
  const { force = false } = opts;

  const configFile = join(cwd, CONFIG_FILE);
  if (existsSync(configFile) && !force) {
    throw new Error(`Ya existe ${CONFIG_FILE}. Usa \`factory init --force\` para sobrescribir.`);
  }

  // Valores que pueden venir por bandera; lo que falte se pregunta por stdin.
  let harness = opts.harness;
  let repo = opts.repo;
  let setupTexto = opts.setup;
  let gatesTexto = opts.gates;

  let respuestas = [];
  if (!harness || !repo || setupTexto === undefined || gatesTexto === undefined) {
    respuestas = await leerStdin();
  }
  let i = 0;
  const siguiente = (porDefecto) => {
    const valor = respuestas[i++];
    return valor === undefined || valor === '' ? porDefecto : valor;
  };

  if (!harness) harness = siguiente(HARNESS_VERIFICADO);
  if (harness !== HARNESS_VERIFICADO) {
    throw new Error(
      `Harness no verificado: ${harness}. Solo ${HARNESS_VERIFICADO} está verificado; codex y custom siguen sin probar.`,
    );
  }
  if (!repo) repo = siguiente('');
  if (!REPO_RE.test(repo)) {
    throw new Error(`Repo inválido: ${repo}. Debe tener la forma owner/repo.`);
  }
  if (setupTexto === undefined) setupTexto = siguiente('');
  if (gatesTexto === undefined) gatesTexto = siguiente('');

  const setupCommands = splitCommands(setupTexto);
  const gatesCommands = splitCommands(gatesTexto);
  const adaptador = resolver(harness);
  // factory solo carga los agentes de la carpeta del harness: otra carpeta quedaría sin uso.
  const agentesDestino = agentDir(harness);
  if (opts.agentsDir && posix.normalize(opts.agentsDir) !== agentesDestino) {
    throw new Error(
      `--agents solo admite ${agentesDestino}: factory carga los agentes de esa carpeta.`,
    );
  }
  const omitidos = [];

  if (opts.skillsDir && !existsSync(resolve(cwd, opts.skillsDir))) {
    throw new Error(`No existe la carpeta de skills: ${opts.skillsDir}`);
  }

  // 1. factory.yaml (ya se comprobó arriba que se puede sobrescribir).
  writeFileSync(configFile, factoryYaml(repo, harness, setupCommands, gatesCommands));

  // 2. Agentes por defecto en la carpeta del harness (sin --force no se sobrescriben).
  const creados = [];
  for (const archivo of readdirSync(AGENT_TEMPLATES).filter((f) => f.endsWith('.md'))) {
    const ruta = posix.join(agentesDestino, archivo);
    const contenido = readFileSync(join(AGENT_TEMPLATES, archivo), 'utf8');
    if (escribirArchivo(join(cwd, ruta), contenido, force)) creados.push(ruta);
    else omitidos.push(ruta);
  }

  // 3. Permisos de Claude (.claude/settings.json).
  const settingsCreado = escribirArchivo(
    join(cwd, '.claude', 'settings.json'),
    claudeSettings(gatesCommands),
    force,
  );
  if (!settingsCreado) omitidos.push('.claude/settings.json');

  // 4. Skills (opcional): cada entrada de la carpeta indicada va a la carpeta de skills del harness.
  const skills = [];
  if (opts.skillsDir) {
    const origen = resolve(cwd, opts.skillsDir);
    const destino = join(cwd, adaptador.dirs.skills);
    mkdirSync(destino, { recursive: true });
    for (const entrada of readdirSync(origen)) {
      const ruta = posix.join(adaptador.dirs.skills, entrada);
      if (existsSync(join(cwd, ruta)) && !force) {
        omitidos.push(ruta);
        continue;
      }
      cpSync(join(origen, entrada), join(cwd, ruta), { recursive: true, force: true });
      skills.push(ruta);
    }
  }

  // 5. Plantilla de PR.
  const templateCreado = escribirArchivo(
    join(cwd, PR_TEMPLATE_DEST),
    readFileSync(PR_TEMPLATE, 'utf8'),
    force,
  );
  if (!templateCreado) omitidos.push(PR_TEMPLATE_DEST);

  // 6. .gitignore (idempotente).
  const gitignoreModificado = actualizarGitignore(cwd);

  // 7. Labels que faltan en GitHub. Si no se pueden crear, se avisa sin deshacer lo escrito.
  let labelsCreados = [];
  let labelsError = null;
  try {
    labelsCreados = ensureLabels({ repo, labels: DEFAULT_LABELS })
      .filter((l) => l.missing)
      .map((l) => l.name);
  } catch (err) {
    labelsError = err.message;
  }

  return {
    repo,
    harness,
    configFile: CONFIG_FILE,
    creados,
    omitidos,
    skills,
    settingsCreado,
    templateCreado,
    gitignoreModificado,
    labelsCreados,
    labelsError,
    agentsDir: agentesDestino,
  };
}
