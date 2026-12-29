// Test harness: a working repo with a local bare `origin`, fake `gh` and `claude`,
// and a way to launch the `factory` binary as a subprocess.
// See tests/README.md.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BIN = join(ROOT, 'bin', 'factory.js');
const FAKES = join(ROOT, 'tests', 'fakes');

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'factory-test',
  GIT_AUTHOR_EMAIL: 'factory-test@example.invalid',
  GIT_COMMITTER_NAME: 'factory-test',
  GIT_COMMITTER_EMAIL: 'factory-test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

export const BASE_CONFIG = { repo: 'acme/widgets' };

// Default agent files (claude harness) and the PR template, so that a repo
// is set up in which preflight passes without warnings.
export const AGENT_FILES = {
  '.claude/agents/triage.md': 'triage agent\n',
  '.claude/agents/research.md': 'research agent\n',
  '.claude/agents/implement.md': 'implement agent\n',
  '.claude/agents/review.md': 'review agent\n',
  '.claude/agents/ship.md': 'ship agent\n',
};
export const TEMPLATE = '## What changes\n\n<summary>\n\n## Why\n\nCloses #<N>\n';
export const GITATTRIBUTES = '* text=auto eol=lf\n';
export const CLEAN_FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

const gitIn = (cwd, ...args) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

/** Builds in `dir` the `origin.git` + `repo/` pair, with an initial commit pushed, that sandboxes copy. */
function buildTemplate(dir) {
  const origin = join(dir, 'origin.git');
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  gitIn(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  gitIn(repo, 'init', '-q', '-b', 'main');
  // A background `git maintenance` would drop its lock file while a sandbox is being copied.
  for (const dir of [origin, repo]) {
    gitIn(dir, 'config', 'maintenance.auto', 'false');
    gitIn(dir, 'config', 'receive.autogc', 'false');
    gitIn(dir, 'config', 'gc.auto', '0');
  }
  gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'initial');
  gitIn(repo, 'remote', 'add', 'origin', origin);
  gitIn(repo, 'push', '-q', '-u', 'origin', 'main');
}

// A single parent folder for everything the sandboxes write, so one antivirus exclusion covers it.
const BASE = join(tmpdir(), 'factory-tests');

/** Creates the folder of one run, with the template inside. Sandboxes are created in it. */
export function createRunRoot() {
  mkdirSync(BASE, { recursive: true });
  const root = mkdtempSync(join(BASE, 'run-'));
  buildTemplate(join(root, 'template'));
  return root;
}

// `tests/run.mjs` creates the folder once per run and deletes it at the end. A test file launched
// on its own (`node --test tests/x.test.mjs`) does the same for its process.
let root = process.env.TEST_SANDBOX_ROOT;
function runRoot() {
  if (!root) {
    root = createRunRoot();
    process.on('exit', () => rmSync(root, { recursive: true, force: true, maxRetries: 20 }));
  }
  return root;
}

/** Copies the `origin.git` + `repo/` pair of `from` into `dir`, pointing the repo at the copied origin. */
function copyPair(from, dir) {
  cpSync(from, dir, { recursive: true });
  const config = join(dir, 'repo', '.git', 'config');
  const url = JSON.stringify(join(dir, 'origin.git')); // git config accepts this quoting
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace(/^(\s*url = ).*$/m, (_, key) => key + url),
  );
}

/**
 * Puts in `dir` a repo whose initial commit, already pushed, holds `files`. The first sandbox of
 * the run with a given content commits it; the rest copy that result without calling `git`.
 */
function prepareRepo(dir, files) {
  const hash = createHash('sha1').update(JSON.stringify(files)).digest('hex');
  const cached = join(runRoot(), `repo-${hash}`);
  if (existsSync(cached)) return copyPair(cached, dir);

  copyPair(join(runRoot(), 'template'), dir);
  const repo = join(dir, 'repo');
  for (const [path, content] of Object.entries(files)) {
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  // The template's empty commit is replaced, so the history is a single "initial" commit.
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '--amend', '--reset-author', '-m', 'initial');
  gitIn(repo, 'push', '-q', '-f', 'origin', 'main');

  // Copied aside and renamed, so another test file never sees a half-written entry.
  const partial = mkdtempSync(join(runRoot(), 'partial-'));
  cpSync(dir, partial, { recursive: true });
  // It fails if another process got there first, or if Windows still holds a file open. Either
  // way this sandbox is ready: the cache only saves time.
  try {
    renameSync(partial, cached);
  } catch {}
}

/**
 * Creates a sandbox.
 * @param {object} opts
 * @param {object|string|null} opts.config  factory.yaml (object → YAML, text as is, null → not written)
 * @param {Record<string,string>} opts.files extra files in the initial commit of the base branch
 * @param {Record<string,object>} opts.issues issues served by the fake `gh`, by number
 * @param {object} opts.claude script for the fake `claude` (see tests/fakes/claude.mjs)
 * @param {object} opts.user login of the fake `gh` ({ login })
 * @param {object} opts.repo response of `gh api repos/{repo}` (permissions)
 * @param {string[]} opts.branches branches on the remote
 * @param {object[]} opts.labels existing labels ({ name, color, description })
 * @param {string[]} opts.collaborators repo collaborator logins
 * @param {Record<string,string>} opts.roles role by login (admin, maintain, write, triage, read)
 * @param {string[]} opts.users logins that exist as users on GitHub
 * @param {Record<string,string>} opts.failOnce `gh` subcommands ("issue edit") that fail once with that stderr
 * @param {Record<string,number>} opts.rateLimit `gh` subcommands that fail with a rate limit that many times
 * @param {boolean} opts.reviewersRateLimited `pr create --reviewer` creates the PR, then fails with a rate limit
 * @param {string} opts.nameWithOwner what the fake `gh repo view` reports (absent: it fails, like a clone without a GitHub remote)
 * @param {object} t node:test context, used to stop a daemon left running when the test ends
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
    roles,
    users,
    pulls = [],
    failOnce = {},
    rateLimit,
    reviewersRateLimited,
    nameWithOwner,
  } = {},
) {
  const dir = mkdtempSync(join(runRoot(), 'factory-test-'));
  // A live daemon may write to the directory while the run's folder is being deleted
  // (ENOTEMPTY): each test stops its own and waits for it to die.
  t?.after(async () => {
    const pid = pidDelDaemon(repoDir);
    if (pid) {
      // Only if a daemon was left running (a failure before the test's `stop`). It is stopped
      // by the factory, not with our own signals, and we wait for it to die.
      spawnSync(process.execPath, [BIN, 'stop'], { cwd: repoDir, env, encoding: 'utf8' });
      await esperarFin(pid);
    }
  });

  const origin = join(dir, 'origin.git');
  const repoDir = join(dir, 'repo');
  const ghState = join(dir, 'gh-state.json');
  const claudeScenario = join(dir, 'claude-scenario.json');
  const claudeLog = join(dir, 'claude-log.jsonl');
  const codexLog = join(dir, 'codex-log.jsonl');
  const npmLog = join(dir, 'npm-log.jsonl');

  const all = { ...files };
  if (config !== null)
    all['factory.yaml'] = typeof config === 'string' ? config : stringify(config);
  if (!Object.keys(all).length) all['README.md'] = '# test repo\n';
  // Before anything else is written in `dir`: the cache holds what is in it at this point.
  prepareRepo(dir, all);

  const login = (user ?? { login: 'tester' }).login;
  const collabs = collaborators ?? [login];
  writeFileSync(
    ghState,
    JSON.stringify(
      {
        issues,
        user: user ?? { login: 'tester', id: 1, name: 'Tess Ter' },
        repo: repo ?? { permissions: { push: true } },
        branches,
        labels,
        pulls,
        files: { ...all },
        collaborators: collabs,
        roles,
        users: users ?? collabs,
        failOnce,
        rateLimit,
        reviewersRateLimited,
        ...(nameWithOwner ? { nameWithOwner } : {}),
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
    FACTORY_NPM_BIN: join(FAKES, 'npm.mjs'),
    FAKE_NPM_LOG: npmLog,
    FACTORY_HOME: join(dir, 'home'),
    FACTORY_REATTEMPT_WAIT_MS: '0',
  };
  delete env.FACTORY_DEBUG;

  return {
    dir,
    repo: repoDir,
    origin,
    env,
    git: (...args) => gitIn(repoDir, ...args),
    /** Runs `factory <args>` in the repo. `input` is stdin (answers for an assistant). Returns { code, stdout, stderr }. */
    // The limit only cuts off a hung `factory`: under CPU load a normal one can take longer than 60 s.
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
    /** Invocations of the fake `codex`: args and stdin received. */
    codexCalls() {
      return readLog(codexLog);
    },
    /** Invocations of the fake `npm`: the args of each one. */
    npmCalls() {
      return readLog(npmLog);
    },
  };
}

// Reads a JSONL record from a double; with no record, an empty list.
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

/** PID of the daemon that `factory start` saves in the repo; 0 if there is none. */
export function pidDelDaemon(repo) {
  try {
    return Number(readFileSync(join(repo, '.factory', 'factory.pid'), 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
}

/** Is the process `pid` still alive? An invalid PID (0, negative) counts as "no". */
export function estaVivo(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Waits (max 5 s) for `pid` to die. Sends no signals: the factory stops the process. */
export async function esperarFin(pid) {
  const limite = Date.now() + 5000;
  while (estaVivo(pid) && Date.now() < limite) await new Promise((r) => setTimeout(r, 50));
}

/** Does this `gh` call change anything on GitHub? */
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
