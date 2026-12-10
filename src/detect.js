// Detection: values `factory init` infers from the clone and offers as defaults.
// Each function returns `{ value, source }` or null. It never throws: failure means "nothing detected".

import { git } from './git.js';
import { gh } from './github.js';

const OWNER_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// `https://github.com/o/r.git`, `git@github.com:o/r.git` and `ssh://git@github.com/o/r` -> `o/r`.
// Any other host yields null.
export function repoFromRemoteUrl(url) {
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(
    url.trim(),
  );
  return match && OWNER_REPO.test(match[1]) ? match[1] : null;
}

function fromGh(cwd) {
  try {
    const { nameWithOwner } = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'], { cwd }));
    return OWNER_REPO.test(nameWithOwner) ? nameWithOwner : null;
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
