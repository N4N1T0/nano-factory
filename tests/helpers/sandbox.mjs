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

/**
 * Crea un sandbox.
 * @param {object} opts
 * @param {object|string|null} opts.config  factory.yaml (objeto → YAML, texto tal cual, null → no se escribe)
 * @param {Record<string,string>} opts.files archivos extra en el commit inicial de la rama base
 * @param {Record<string,object>} opts.issues issues del `gh` falso, por número
 * @param {object} opts.claude guion del `claude` falso (ver tests/fakes/claude.mjs)
 * @param {object} t contexto de node:test, para limpiar al terminar
 */
export function sandbox(
  t,
  { config = BASE_CONFIG, files = {}, issues = {}, claude = {}, user } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-test-'));
  t?.after(() => rmSync(dir, { recursive: true, force: true }));

  const origin = join(dir, 'origin.git');
  const repo = join(dir, 'repo');
  const ghState = join(dir, 'gh-state.json');
  const claudeScenario = join(dir, 'claude-scenario.json');
  const claudeLog = join(dir, 'claude-log.jsonl');

  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

  mkdirSync(repo);
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(repo, 'init', '-q', '-b', 'main');
  const all = { ...files };
  if (config !== null)
    all['factory.yaml'] = typeof config === 'string' ? config : stringify(config);
  if (!Object.keys(all).length) all['README.md'] = '# repo de prueba\n';
  for (const [path, content] of Object.entries(all)) {
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'inicial');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  writeFileSync(
    ghState,
    JSON.stringify({ issues, user: user ?? { login: 'tester' }, calls: [] }, null, 2),
  );
  writeFileSync(claudeScenario, JSON.stringify(claude, null, 2));

  const env = {
    ...process.env,
    ...GIT_ENV,
    FACTORY_GH_BIN: join(FAKES, 'gh.mjs'),
    FACTORY_CLAUDE_BIN: join(FAKES, 'claude.mjs'),
    FAKE_GH_STATE: ghState,
    FAKE_CLAUDE_SCENARIO: claudeScenario,
    FAKE_CLAUDE_LOG: claudeLog,
  };
  delete env.FACTORY_DEBUG;

  return {
    dir,
    repo,
    origin,
    env,
    git: (...args) => git(repo, ...args),
    /** Lanza `factory <args>` en el repo. Devuelve { code, stdout, stderr }. */
    run(args, { timeout = 60_000 } = {}) {
      const r = spawnSync(process.execPath, [BIN, ...args], {
        cwd: repo,
        env,
        encoding: 'utf8',
        timeout,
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
      try {
        return readFileSync(claudeLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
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
