// GitHub access, always through the `gh` CLI.

import { spawnSync } from 'node:child_process';
import { binCommand } from './bin.js';

export class GhError extends Error {
  constructor(args, stderr, status) {
    super(`gh ${args.join(' ')} failed (code ${status}): ${stderr || 'no error output'}`);
    this.name = 'GhError';
    this.args = args;
    this.stderr = stderr;
    this.status = status;
  }
}

// Only rate limits are retried: GitHub rejects the request without running it, so running it
// again cannot duplicate a comment or a PR. A 502 or 503 may come after the write was done.
const RATE_LIMIT =
  /rate limit (already )?exceeded|secondary rate limit|submitted too quickly|abuse detection|HTTP 429/i;
const RETRIES = 3;
const RETRY_WAIT_MS = 60_000;

export function isRateLimit(err) {
  return err instanceof GhError && RATE_LIMIT.test(err.stderr);
}

function retryWaitMs() {
  const ms = Number(process.env.FACTORY_GH_RETRY_WAIT_MS || RETRY_WAIT_MS);
  return ms >= 0 ? ms : RETRY_WAIT_MS;
}

export function gh(args, opts) {
  for (let retry = 1; ; retry++) {
    try {
      return runGh(args, opts);
    } catch (err) {
      // `gh pr create` prints the URL when the PR exists and a later request failed: running it
      // again would fail, so `createPr` finishes the job.
      const created = args[0] === 'pr' && args[1] === 'create' && err.stdout?.trim();
      if (retry > RETRIES || created || !isRateLimit(err)) throw err;
      const ms = retryWaitMs();
      process.stderr.write(
        `gh ${args[0]} ${args[1]}: rate limited, retry ${retry}/${RETRIES} in ${ms / 1000}s\n`,
      );
      // Blocking, like the call itself: every caller of gh() is synchronous.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }
  }
}

function runGh(args, { input, cwd } = {}) {
  const { cmd, args: argv } = binCommand('gh', args);
  const r = spawnSync(cmd, argv, { encoding: 'utf8', input, cwd, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    if (r.error.code === 'ENOENT') {
      throw new Error(
        'Cannot find `gh`. Install it from https://cli.github.com/ and run `gh auth login`.',
      );
    }
    throw r.error;
  }
  if (r.status !== 0) {
    const err = new GhError(args, (r.stderr || '').trim(), r.status);
    err.stdout = r.stdout;
    throw err;
  }
  return r.stdout;
}

export function ghJson(args, opts) {
  return JSON.parse(gh(args, opts));
}

// Same as ghJson, but a 404 returns { ok: false, notFound: true } instead of throwing.
export function ghTry(args, opts) {
  try {
    return { ok: true, data: ghJson(args, opts) };
  } catch (err) {
    if (err instanceof GhError && /404/.test(err.stderr)) return { ok: false, notFound: true };
    throw err;
  }
}

const ISSUE_FIELDS = 'number,title,body,state,labels,comments,url';

export function getIssue(repo, number) {
  return ghJson(['issue', 'view', String(number), '-R', repo, '--json', ISSUE_FIELDS]);
}

export function getLogin() {
  return ghJson(['api', 'user']).login;
}

// The noreply address ties commits to the gh user's account; deploy integrations such as Vercel block unknown authors.
export function getCommitIdentity() {
  const { login, id, name } = ghJson(['api', 'user']);
  return { name: name || login, email: `${id}+${login}@users.noreply.github.com` };
}

export function repoInfo(repo) {
  return ghJson(['api', `repos/${repo}`]);
}

export function branchExists(repo, base) {
  return ghTry(['api', `repos/${repo}/branches/${base}`]).ok;
}

export function listLabels(repo) {
  return ghJson(['api', `repos/${repo}/labels?per_page=100`]);
}

export function createLabel(repo, name, color, description) {
  gh(['label', 'create', name, '--repo', repo, '--color', color, '--description', description]);
}

// Content of a file on a branch (base64 decoded), or null if it does not exist.
export function readBaseFile(repo, path, ref) {
  const r = ghTry(['api', `repos/${repo}/contents/${path}?ref=${ref}`]);
  if (!r.ok || Array.isArray(r.data)) return null;
  if (r.data.encoding === 'base64') return Buffer.from(r.data.content, 'base64').toString('utf8');
  return typeof r.data.content === 'string' ? r.data.content : null;
}

// List of entries in a directory on a branch, or [] if it does not exist.
export function listDir(repo, dir, ref) {
  const r = ghTry(['api', `repos/${repo}/contents/${dir}?ref=${ref}`]);
  return r.ok && Array.isArray(r.data) ? r.data : [];
}

export function userExists(login) {
  return ghTry(['api', `users/${login}`]).ok;
}

export function isCollaborator(repo, login) {
  try {
    gh(['api', `repos/${repo}/collaborators/${login}`]);
    return true;
  } catch (err) {
    if (err instanceof GhError && /404/.test(err.stderr)) return false;
    throw err;
  }
}

// Lists the open issues with a given label.
export function listByLabel(config, labelName) {
  const out = gh([
    'issue',
    'list',
    '--repo',
    config.repo,
    '--label',
    labelName,
    '--json',
    'number,title,body',
  ]);
  if (!out.trim()) return [];
  try {
    return JSON.parse(out);
  } catch {
    return [];
  }
}

// Lists the open issues with the `factory-ready` label (or the configured label).
export function listReady(config) {
  return listByLabel(config, config.labels.ready);
}

// Does the user have write permission on the repo? `permission` is GitHub's legacy level:
// maintain reads as `write`, triage as `read`. A 404 (no such user) is no permission.
export function canWrite(repo, login) {
  const r = ghTry(['api', `repos/${repo}/collaborators/${login}/permission`]);
  return r.ok && ['admin', 'write'].includes(r.data.permission);
}

// Does whoever added the label `labelName` to the issue have write permission?
// Looks for the last `labeled` event with that label, across every page of events.
export function labelActorCanWrite(repo, number, labelName) {
  const pages = ghJson([
    'api',
    `repos/${repo}/issues/${number}/events?per_page=100`,
    '--paginate',
    '--slurp',
  ]);

  const labeled = pages
    .flat()
    .filter((e) => e.event === 'labeled' && e.label?.name === labelName)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const actor = labeled[0]?.actor?.login;
  return Boolean(actor) && canWrite(repo, actor);
}

// Removes and adds labels on an issue in a single call. gh tolerates removing labels the issue does not have.
export function transicion(config, number, { remove = [], poner = [] }) {
  const args = ['issue', 'edit', String(number), '--repo', config.repo];
  for (const l of remove) args.push('--remove-label', l);
  for (const l of poner) args.push('--add-label', l);
  gh(args);
}
