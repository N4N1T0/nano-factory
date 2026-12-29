// PR: mention resolution, delivery context block and PR opening.

import { commitAll, git } from './git.js';
import {
  getCommitIdentity,
  gh,
  ghJson,
  ghTry,
  isRateLimit,
  listDir,
  readBaseFile,
} from './github.js';

const BOT = /@[A-Za-z0-9][A-Za-z0-9-]*\[bot\]/g;

export function branchFor(number) {
  return `factory/issue-${number}`;
}

// Mentions from `pr.reviewers` with their source: explicit list, bots from the
// workflows (`auto`) or none. Returns [{ mention, source }].
export function resolveReviewers(config, { base } = {}) {
  const r = config.pr.reviewers;
  if (r === 'none') return [];
  if (Array.isArray(r)) return r.map((mention) => ({ mention, source: 'pr.reviewers' }));

  const ref = base ?? config.base;
  const seen = new Set();
  const found = [];
  for (const f of listDir(config.repo, '.github/workflows', ref)) {
    if (f.type !== 'file') continue;
    const content = readBaseFile(config.repo, f.path, ref);
    if (content == null) continue;
    for (const mention of content.match(BOT) ?? []) {
      if (seen.has(mention)) continue;
      seen.add(mention);
      found.push({ mention, source: f.path });
    }
  }
  return found;
}

// "PR delivery" block that the ship agent receives.
export function prContext(config, issue, reviewers) {
  return {
    issue: issue.number,
    branch: branchFor(issue.number),
    base: config.base,
    template: config.pr.template,
    draft: config.pr.draft,
    reviewers: reviewers.map((r) => r.mention),
  };
}

// Checks whether there is already an open PR whose head branch is factory/issue-N.
export function prOpen(config, number) {
  const [owner] = config.repo.split('/');
  const head = `${owner}:${branchFor(number)}`;
  const r = ghTry([
    'api',
    `repos/${config.repo}/pulls?head=${encodeURIComponent(head)}&state=open`,
  ]);
  if (!r.ok) return null;
  const pulls = Array.isArray(r.data) ? r.data : [];
  return pulls.find((p) => (p.head && p.head.ref === branchFor(number)) || p.head === head) ?? null;
}

// Validates the ship.json artifact: title, body with `Closes #N` and the mentions
// configured in pr.reviewers. Returns a list of problems (empty = valid).
export function validateShip(ship, { number, reviewers }) {
  const problems = [];
  if (!ship || typeof ship !== 'object' || Array.isArray(ship)) {
    problems.push('ship.json is not an object');
    return problems;
  }
  if (!ship.title || !String(ship.title).trim()) {
    problems.push('ship.json has no `title`');
  }
  if (!ship.body || !String(ship.body).trim()) {
    problems.push('ship.json has no `body`');
  } else {
    const body = String(ship.body);
    if (!body.includes(`Closes #${number}`)) {
      problems.push(`the PR body does not include \`Closes #${number}\``);
    }
    for (const r of reviewers) {
      if (!body.includes(r)) {
        problems.push(`the PR body does not include the mention \`${r}\``);
      }
    }
  }
  return problems;
}

// Commits, pushes and creates (or updates) the PR. Respects pr.draft.
// Returns { number, url }.
export function openPr(config, issue, ship, { worktreeDir, force = false } = {}) {
  const number = issue.number;
  const branch = branchFor(number);

  commitAll(worktreeDir, ship.title, getCommitIdentity());

  const pushArgs = force
    ? ['push', '--force-with-lease', 'origin', branch]
    : ['push', 'origin', branch];
  const push = git(pushArgs, { cwd: worktreeDir });
  if (push.code !== 0) throw new Error(`could not push: ${push.stderr}`);

  const reviewers = resolveReviewers(config, { base: config.base });
  const existente = prOpen(config, number);

  if (existente) {
    // `gh pr edit` does not accept --reviewer: use --add-reviewer (it only adds).
    const addReviewerArgs = reviewers.flatMap((r) => ['--add-reviewer', r.mention]);
    gh([
      'pr',
      'edit',
      String(existente.number),
      '--title',
      String(ship.title),
      '--body',
      String(ship.body),
      ...addReviewerArgs,
      '-R',
      config.repo,
    ]);
    return { number: existente.number, url: existente.url };
  }

  return createPr(config, { title: ship.title, body: ship.body, branch, reviewers });
}

// `gh pr create` for a pushed branch, with pr.draft. Returns { number, url }. An error thrown once
// the PR exists carries `created: true`.
export function createPr(config, { title, body, branch, reviewers }) {
  const [owner] = config.repo.split('/');
  const createArgs = [
    'pr',
    'create',
    '--title',
    String(title),
    '--body',
    String(body),
    '--base',
    config.base,
    '--head',
    `${owner}:${branch}`,
    ...reviewers.flatMap((r) => ['--reviewer', r.mention]),
  ];
  if (config.pr.draft) createArgs.push('--draft');
  // `gh pr create` does not accept --json: it prints the PR URL to stdout.
  createArgs.push('-R', config.repo);
  let url;
  let reviewersPending = false;
  try {
    url = gh(createArgs).trim();
  } catch (err) {
    url = isRateLimit(err) && err.stdout?.trim();
    if (!url) throw err;
    reviewersPending = true;
  }
  try {
    if (reviewersPending) {
      const add = reviewers.flatMap((r) => ['--add-reviewer', r.mention]);
      gh(['pr', 'edit', url, ...add, '-R', config.repo]);
    }
    const created = ghJson(['pr', 'view', url, '-R', config.repo, '--json', 'number,url']);
    return { number: created.number, url: created.url };
  } catch (err) {
    err.created = true;
    throw err;
  }
}
