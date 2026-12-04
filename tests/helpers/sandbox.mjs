// Arnés de test: un repo de trabajo con `origin` bare local, `gh` y `claude`
// falsos y una forma de lanzar el binario `factory` como subproceso.
// Ver tests/README.md.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = join(ROOT, 'bin', 'factory.js');
const FAKES = join(ROOT, 'tests', 'fakes');

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'factory-test',
  GIT_AUTHOR_EMAIL: 'factory-test@example.invalid',
  GIT_COMMITTER_NAME: 'factory-test',
  GIT_COMMITTER_EMAIL: 'factory-test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

export const BASE_CONFIG = { repo: 'acme/widgets' };

// Archivos de los agentes por defecto (harness claude) y la plantilla de PR,
// para montar un repo donde el preflight pasa sin avisos.
export const AGENT_FILES = {
  '.claude/agents/triage.md': 'agente triage\n',
  '.claude/agents/research.md': 'agente research\n',
  '.claude/agents/implement.md': 'agente implement\n',
  '.claude/agents/review.md': 'agente review\n',
  '.claude/agents/ship.md': 'agente ship\n',
};
export const TEMPLATE = '## Qué cambia\n\n<resumen>\n\n## Por qué\n\nCloses #<N>\n';
export const GITATTRIBUTES = '* text=auto eol=lf\n';
export const CLEAN_FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

/**
 * Crea un sandbox.
 * @param {object} opts
 * @param {object|string|null} opts.config  factory.yaml (objeto → YAML, texto tal cual, null → no se escribe)
 * @param {Record<string,string>} opts.files archivos extra en el commit inicial de la rama base
 * @param {Record<string,object>} opts.issues issues del `gh` falso, por número
 * @param {object} opts.claude guion del `claude` falso (ver tests/fakes/claude.mjs)
 * @param {object} opts.user login del `gh` falso ({ login })
 * @param {object} opts.repo respuesta de `gh api repos/{repo}` (permisos)
 * @param {string[]} opts.branches ramas del remoto
 * @param {object[]} opts.labels labels existentes ({ name, color, description })
 * @param {string[]} opts.collaborators logins colaboradores del repo
 * @param {string[]} opts.users logins que existen como usuario en GitHub
 * @param {object} t contexto de node:test, para limpiar al terminar
 */
export function sandbox(
  t,
  {
    config = BASE_CONFIG,
    files = {},
    issues = {},
    claude = {},
    user,
    repo,
    branches = ['main'],
    labels = [],
    collaborators,
    users,
    pulls = [],
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-test-'));
  // Un daemon vivo puede escribir en el directorio mientras se borra (ENOTEMPTY): primero se
  // para y se espera a que muera. rmSync reintenta por si Windows tarda en soltar un fichero.
  t?.after(async () => {
    const pid = pidDelDaemon(repoDir);
    if (pid) {
      // Solo si quedó un daemon sin parar (fallo antes del `stop` del test). Se para con la
      // factory, no con señales propias, y se espera a que muera.
      spawnSync(process.execPath, [BIN, 'stop'], { cwd: repoDir, env, encoding: 'utf8' });
      await esperarFin(pid);
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  const origin = join(dir, 'origin.git');
  const repoDir = join(dir, 'repo');
  const ghState = join(dir, 'gh-state.json');
  const claudeScenario = join(dir, 'claude-scenario.json');
  const claudeLog = join(dir, 'claude-log.jsonl');
  const codexLog = join(dir, 'codex-log.jsonl');

  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

  mkdirSync(repoDir);
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(repoDir, 'init', '-q', '-b', 'main');
  const all = { ...files };
  if (config !== null)
    all['factory.yaml'] = typeof config === 'string' ? config : stringify(config);
  if (!Object.keys(all).length) all['README.md'] = '# repo de prueba\n';
  for (const [path, content] of Object.entries(all)) {
    const target = join(repoDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-q', '-m', 'inicial');
  git(repoDir, 'remote', 'add', 'origin', origin);
  git(repoDir, 'push', '-q', '-u', 'origin', 'main');

  const login = (user ?? { login: 'tester' }).login;
  const collabs = collaborators ?? [login];
  writeFileSync(
    ghState,
    JSON.stringify(
      {
        issues,
        user: user ?? { login: 'tester' },
        repo: repo ?? { permissions: { push: true } },
        branches,
        labels,
        pulls,
        files: { ...all },
        collaborators: collabs,
        users: users ?? collabs,
        calls: [],
      },
      null,
      2,
    ),
  );
  writeFileSync(claudeScenario, JSON.stringify(claude, null, 2));

  const env = {
    ...process.env,
    ...GIT_ENV,
    FACTORY_GH_BIN: join(FAKES, 'gh.mjs'),
    FACTORY_CLAUDE_BIN: join(FAKES, 'claude.mjs'),
    FACTORY_CODEX_BIN: join(FAKES, 'codex.mjs'),
    FAKE_GH_STATE: ghState,
    FAKE_CLAUDE_SCENARIO: claudeScenario,
    FAKE_CLAUDE_LOG: claudeLog,
    FAKE_CODEX_LOG: codexLog,
  };
  delete env.FACTORY_DEBUG;

  return {
    dir,
    repo: repoDir,
    origin,
    env,
    git: (...args) => git(repoDir, ...args),
    /** Lanza `factory <args>` en el repo. `input` es el stdin (respuestas de un asistente). Devuelve { code, stdout, stderr }. */
    // El límite solo corta un `factory` colgado: bajo carga de CPU uno normal puede tardar más de 60 s.
    run(args, { timeout = 180_000, input = '' } = {}) {
      const r = spawnSync(process.execPath, [BIN, ...args], {
        cwd: repoDir,
        env,
        encoding: 'utf8',
        timeout,
        input,
      });
      if (r.error) throw r.error;
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    ghState: () => JSON.parse(readFileSync(ghState, 'utf8')),
    ghCalls() {
      return this.ghState().calls;
    },
    ghWrites() {
      return this.ghCalls().filter(isGhWrite);
    },
    claudeCalls() {
      return readLog(claudeLog);
    },
    /** Invocaciones del `codex` falso: args y stdin recibido. */
    codexCalls() {
      return readLog(codexLog);
    },
  };
}

// Lee un registro JSONL de un doble; sin registro, lista vacía.
function readLog(file) {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/** PID del daemon que guarda `factory start` en el repo; 0 si no hay. */
export function pidDelDaemon(repo) {
  try {
    return Number(readFileSync(join(repo, '.factory', 'factory.pid'), 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
}

/** ¿Sigue vivo el proceso `pid`? Un PID no válido (0, negativo) es "no". */
export function estaVivo(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Espera (máx. 5 s) a que muera `pid`. No envía señales: para el proceso la factory. */
export async function esperarFin(pid) {
  const limite = Date.now() + 5000;
  while (estaVivo(pid) && Date.now() < limite) await new Promise((r) => setTimeout(r, 50));
}

/** ¿Esta llamada a `gh` cambia algo en GitHub? */
export function isGhWrite(args) {
  const [a, b] = args;
  if (a === 'api') {
    const method = args[args.indexOf('-X') + 1] ?? args[args.indexOf('--method') + 1];
    const hasMethod = args.includes('-X') || args.includes('--method');
    if (hasMethod) return method.toUpperCase() !== 'GET';
    return args.some((x) => ['-f', '-F', '--field', '--raw-field', '--input'].includes(x));
  }
  const writes = {
    issue: [
      'create',
      'edit',
      'comment',
      'close',
      'reopen',
      'delete',
      'lock',
      'unlock',
      'transfer',
      'pin',
      'unpin',
    ],
    label: ['create', 'edit', 'delete', 'clone'],
    pr: ['create', 'edit', 'comment', 'close', 'reopen', 'merge', 'ready', 'review'],
    repo: ['create', 'edit', 'delete', 'fork', 'rename', 'archive'],
  };
  return Boolean(writes[a]?.includes(b));
}
