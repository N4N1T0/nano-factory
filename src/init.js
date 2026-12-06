// Wizard `factory init`: deja un repo listo para `factory start`.
// Pide harness, repo, comandos de setup, gates y, con `custom`, la plantilla de comando;
// escribe factory.yaml, copia los agentes y las skills por defecto, genera los permisos de Claude,
// copia la plantilla de PR, actualiza .gitignore, escribe .gitattributes y crea los labels que faltan.
// En un repo ya configurado no pregunta ni reescribe factory.yaml: solo crea lo que falta.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

import { CONFIG_FILE, DEFAULT_LABELS, HARNESSES, loadConfig } from './config.js';
import { plantillaProblema } from './harnesses/custom.js';
import { agentDir, harness as resolver } from './harnesses/index.js';
import { ensureLabels } from './labels.js';

const PKG_ROOT = join(dirname(dirname(fileURLToPath(import.meta.url))));
const TEMPLATES_DIR = join(PKG_ROOT, 'templates');
const AGENT_TEMPLATES = join(TEMPLATES_DIR, 'agents');
const SKILL_TEMPLATES = join(TEMPLATES_DIR, 'skills');
const PR_TEMPLATE = join(TEMPLATES_DIR, 'pr-template.md');

// Rutas relativas (con /) de todos los ficheros de una carpeta, a cualquier profundidad.
function archivosDe(dir, base = dir) {
  const out = [];
  for (const entrada of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entrada.name);
    if (entrada.isDirectory()) out.push(...archivosDe(abs, base));
    else out.push(relative(base, abs).split(sep).join(posix.sep));
  }
  return out;
}

const GITIGNORE_ADDITIONS = ['.factory/*', '!.factory/pr-template.md'];

const PR_TEMPLATE_DEST = '.factory/pr-template.md';

// Fin de línea fijo: el repo guarda LF y el checkout lo respeta aunque core.autocrlf=true (issue #39).
const GITATTRIBUTES_DEST = '.gitattributes';
export const GITATTRIBUTES_CONTENIDO = '* text=auto eol=lf\n';

// Harness que se propone si no se responde nada.
const HARNESS_POR_DEFECTO = 'claude';

// Pasos por defecto. Los comandos de `setup` y `gates` se piden al usuario.
export function defaultSteps(gatesCommands) {
  return [
    { name: 'triage', agent: 'triage', needs_info: true },
    { name: 'research', agent: 'research' },
    { name: 'implement', agent: 'implement' },
    { name: 'review', agent: 'review', on_fail: 'implement', read_only: true, scope: 'research' },
    ...(gatesCommands.length
      ? [{ name: 'gates', command: gatesCommands, on_fail: 'implement' }]
      : []),
    { name: 'ship', agent: 'ship', pr: true },
  ];
}

export function factoryYaml(repo, harness, setupCommands, gatesCommands, harnessCommand = null) {
  return stringify({
    repo,
    base: 'main',
    poll_seconds: 60,
    workdir: '.factory/work',
    harness,
    ...(harnessCommand ? { harness_command: harnessCommand } : {}),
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

// Permisos de Claude: allow mínimo (lectura, edición, git de solo lectura y los gates) y deny explícito.
// git de solo lectura deja a review comprobar el alcance del diff; commit, push y reset siguen denegados.
// Una ejecución desatendida no espera aprobación gracias a `--permission-prompts none` (adaptador claude).
export function claudeSettings(gatesCommands = []) {
  const allow = [
    'Read',
    'Glob',
    'Grep',
    'Edit',
    'Write',
    'Bash(git diff:*)',
    'Bash(git status:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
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

// Busca una regla `* ... text=auto ... eol=lf` (la que escribe init) entre las líneas útiles.
export function tieneReglaEol(texto) {
  return texto
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter((linea) => linea && !linea.startsWith('#'))
    .some((linea) => {
      const [patron, ...atributos] = linea.split(/\s+/);
      return patron === '*' && atributos.includes('text=auto') && atributos.includes('eol=lf');
    });
}

// Escribe el archivo salvo que ya exista y no haya --force; si existe y no coincide, lo anota en `difieren`.
function escribirArchivo(
  cwd,
  ruta,
  contenido,
  force,
  difieren,
  coincide = (texto) => texto === contenido,
) {
  const abs = join(cwd, ruta);
  if (existsSync(abs) && !force) {
    if (!coincide(readFileSync(abs, 'utf8'))) difieren.push(ruta);
    return false;
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contenido);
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

const BANDERAS_DE_CONFIG = ['harness', 'repo', 'setup', 'gates', 'command'];

// Repo ya configurado: factory.yaml es del usuario, se lee y no se reescribe.
function desdeConfig(cwd, opts) {
  const banderas = BANDERAS_DE_CONFIG.filter((b) => opts[b] !== undefined);
  if (banderas.length) {
    throw new Error(
      `Ya existe ${CONFIG_FILE}: ${banderas.map((b) => `--${b}`).join(', ')} solo vale con --force, que lo sobrescribe.`,
    );
  }
  const config = loadConfig(cwd);
  return {
    harness: config.harness,
    repo: config.repo,
    labels: config.labels,
    gatesCommands: config.pipeline.steps
      .filter((s) => s.type === 'command')
      .flatMap((s) => s.command),
    yaml: null,
  };
}

// Valores que pueden venir por bandera; lo que falte se pregunta por stdin.
async function desdeAsistente(opts) {
  let harness = opts.harness;
  let repo = opts.repo;
  let setupTexto = opts.setup;
  let gatesTexto = opts.gates;
  let plantilla = opts.command;

  const faltaPlantilla = () => (harness ?? '') === 'custom' && plantilla === undefined;
  let respuestas = [];
  if (
    !harness ||
    !repo ||
    setupTexto === undefined ||
    gatesTexto === undefined ||
    faltaPlantilla()
  ) {
    respuestas = await leerStdin();
  }
  let i = 0;
  const siguiente = (porDefecto) => {
    const valor = respuestas[i++];
    return valor === undefined || valor === '' ? porDefecto : valor;
  };

  if (!harness) harness = siguiente(HARNESS_POR_DEFECTO);
  if (!HARNESSES.includes(harness)) {
    throw new Error(`Harness desconocido: ${harness}. Debe ser uno de: ${HARNESSES.join(', ')}.`);
  }
  if (!repo) repo = siguiente('');
  if (!REPO_RE.test(repo)) {
    throw new Error(`Repo inválido: ${repo}. Debe tener la forma owner/repo.`);
  }
  if (setupTexto === undefined) setupTexto = siguiente('');
  if (gatesTexto === undefined) gatesTexto = siguiente('');
  if (faltaPlantilla()) plantilla = siguiente('');

  if (harness === 'custom') {
    const problema = plantillaProblema(plantilla);
    if (problema) throw new Error(problema);
  } else if (plantilla !== undefined) {
    throw new Error('--command solo vale con --harness custom.');
  }

  const setupCommands = splitCommands(setupTexto);
  const gatesCommands = splitCommands(gatesTexto);
  return {
    harness,
    repo,
    labels: DEFAULT_LABELS,
    gatesCommands,
    yaml: factoryYaml(
      repo,
      harness,
      setupCommands,
      gatesCommands,
      harness === 'custom' ? plantilla : null,
    ),
  };
}

export async function init(cwd, opts = {}) {
  const { force = false } = opts;
  const configFile = join(cwd, CONFIG_FILE);
  const { harness, repo, labels, gatesCommands, yaml } =
    existsSync(configFile) && !force ? desdeConfig(cwd, opts) : await desdeAsistente(opts);

  const adaptador = resolver(harness);
  // factory solo carga los agentes de la carpeta del harness: otra carpeta quedaría sin uso.
  // Un harness sin carpeta de agentes (custom) los gestiona su plantilla de comando.
  const agentesDestino = agentDir(harness);
  if (opts.agentsDir && posix.normalize(opts.agentsDir) !== agentesDestino) {
    throw new Error(
      agentesDestino
        ? `--agents solo admite ${agentesDestino}: factory carga los agentes de esa carpeta.`
        : `--agents no aplica al harness ${harness}: sus agentes los gestiona su plantilla de comando.`,
    );
  }
  if (opts.skillsDir && !adaptador.dirs.skills) {
    throw new Error(`--skills no aplica al harness ${harness}: no tiene skills.`);
  }
  const omitidos = [];
  const difieren = [];

  if (opts.skillsDir && !existsSync(resolve(cwd, opts.skillsDir))) {
    throw new Error(`No existe la carpeta de skills: ${opts.skillsDir}`);
  }

  // 1. factory.yaml: solo si no existía o hay --force.
  if (yaml) writeFileSync(configFile, yaml);

  // 2. Agentes por defecto en la carpeta del harness (sin --force no se sobrescriben).
  const creados = [];
  if (agentesDestino) {
    for (const archivo of readdirSync(AGENT_TEMPLATES).filter((f) => f.endsWith('.md'))) {
      const ruta = posix.join(agentesDestino, archivo);
      const contenido = readFileSync(join(AGENT_TEMPLATES, archivo), 'utf8');
      if (escribirArchivo(cwd, ruta, contenido, force, difieren)) creados.push(ruta);
    }
  }

  // 3. Permisos del harness (solo Claude: .claude/settings.json).
  const settingsCreado =
    !!adaptador.permissions &&
    escribirArchivo(cwd, adaptador.permissions, claudeSettings(gatesCommands), force, difieren);

  // 4. Skills por defecto en la carpeta de skills del harness (sin --force no se sobrescriben).
  const skills = [];
  if (adaptador.dirs?.skills) {
    for (const rel of archivosDe(SKILL_TEMPLATES)) {
      const ruta = posix.join(adaptador.dirs.skills, rel);
      const contenido = readFileSync(join(SKILL_TEMPLATES, rel), 'utf8');
      if (escribirArchivo(cwd, ruta, contenido, force, difieren)) skills.push(ruta);
    }
  }

  // 4b. Skills (opcional): cada entrada de la carpeta indicada va a la carpeta de skills del harness.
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
    cwd,
    PR_TEMPLATE_DEST,
    readFileSync(PR_TEMPLATE, 'utf8'),
    force,
    difieren,
  );

  // 6. .gitignore (idempotente).
  const gitignoreModificado = actualizarGitignore(cwd);

  // 6b. .gitattributes: uno existente solo difiere si le falta la regla de fin de línea.
  const gitattributesCreado = escribirArchivo(
    cwd,
    GITATTRIBUTES_DEST,
    GITATTRIBUTES_CONTENIDO,
    force,
    difieren,
    tieneReglaEol,
  );

  // 7. Labels que faltan en GitHub. Si no se pueden crear, se avisa sin deshacer lo escrito.
  let labelsCreados = [];
  let labelsError = null;
  try {
    labelsCreados = ensureLabels({ repo, labels })
      .filter((l) => l.missing)
      .map((l) => l.name);
  } catch (err) {
    labelsError = err.message;
  }

  return {
    repo,
    harness,
    sinVerificar: !adaptador.verified,
    configFile: yaml ? CONFIG_FILE : null,
    creados,
    omitidos,
    difieren,
    skills,
    settingsCreado,
    settingsRuta: adaptador.permissions,
    templateCreado,
    gitignoreModificado,
    gitattributesCreado,
    labelsCreados,
    labelsError,
    agentsDir: agentesDestino,
  };
}
