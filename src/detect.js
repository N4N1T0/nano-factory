// Detection: values `factory init` infers from the clone and offers as defaults.
// `detectRepo` returns `{ value, source }` or null. It never throws: failure means "nothing detected".

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { git } from './git.js';
import { gh } from './github.js';

export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// `https://github.com/o/r.git`, `git@github.com:o/r.git` and `ssh://git@github.com/o/r` -> `o/r`.
// Any other host yields null.
export function repoFromRemoteUrl(url) {
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(
    url.trim(),
  );
  return match && REPO_RE.test(match[1]) ? match[1] : null;
}

function fromGh(cwd) {
  try {
    const { nameWithOwner } = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'], { cwd }));
    return REPO_RE.test(nameWithOwner) ? nameWithOwner : null;
  } catch {
    return null;
  }
}

function fromRemote(cwd) {
  try {
    const r = git(['remote', 'get-url', 'origin'], { cwd });
    return r.code === 0 ? repoFromRemoteUrl(r.stdout) : null;
  } catch {
    return null;
  }
}

// The repo (`owner/repo`): `gh repo view` first, then the `origin` remote.
export function detectRepo(cwd) {
  const viaGh = fromGh(cwd);
  if (viaGh) return { value: viaGh, source: 'gh repo view' };
  const viaRemote = fromRemote(cwd);
  if (viaRemote) return { value: viaRemote, source: 'git remote get-url origin' };
  return null;
}

// Lockfile -> package manager, in priority order (pnpm, yarn, npm) when several exist.
const NODE_MANAGERS = [
  { lockfile: 'pnpm-lock.yaml', name: 'pnpm', setup: 'pnpm install --frozen-lockfile' },
  { lockfile: 'yarn.lock', name: 'yarn', setup: 'yarn install --frozen-lockfile' },
  { lockfile: 'package-lock.json', name: 'npm', setup: 'npm ci' },
];

// Gate scripts in run order (fast checks first). `check` wins over `lint`: it already includes it.
function gateScripts(scripts) {
  const has = (name) => typeof scripts[name] === 'string';
  const picked = [];
  if (has('typecheck')) picked.push('typecheck');
  if (has('check')) picked.push('check');
  else if (has('lint')) picked.push('lint');
  if (has('test')) picked.push('test');
  return picked;
}

function gateCommand(manager, script) {
  if (script === 'test') return `${manager} test`;
  return manager === 'yarn' ? `yarn ${script}` : `${manager} run ${script}`;
}

// Setup and gates of a Node project. Pure: `packageJson` is the root `package.json` text (or null/undefined)
// and `lockfiles` the names of the lockfiles present. Returns `{ setup, gates, sources }`; never throws.
// `sources` has `setup` and `gates` (strings) only for what was detected, and `packageJson: true` when the file parsed.
export function detectNode({ packageJson, lockfiles = [] } = {}) {
  const result = { setup: [], gates: [], sources: {} };
  let scripts = null;
  try {
    const parsed = JSON.parse(packageJson);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.scripts &&
      typeof parsed.scripts === 'object'
    ) {
      scripts = parsed.scripts;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      result.sources.packageJson = true;
    }
  } catch {
    // Missing or malformed package.json: nothing detected.
  }
  if (!result.sources.packageJson) return result;

  const manager = NODE_MANAGERS.find((m) => lockfiles.includes(m.lockfile));
  if (manager) {
    result.setup = [manager.setup];
    result.sources.setup = manager.lockfile;
  }
  const picked = scripts ? gateScripts(scripts) : [];
  if (picked.length) {
    result.gates = picked.map((s) => gateCommand(manager?.name ?? 'npm', s));
    result.sources.gates = `package.json scripts: ${picked.join(', ')}`;
  }
  return result;
}

// Reads the root of the repo and runs `detectNode`. Never throws.
export function detectProject(cwd) {
  try {
    const file = join(cwd, 'package.json');
    return detectNode({
      packageJson: existsSync(file) ? readFileSync(file, 'utf8') : null,
      lockfiles: NODE_MANAGERS.map((m) => m.lockfile).filter((l) => existsSync(join(cwd, l))),
    });
  } catch {
    return detectNode();
  }
}
