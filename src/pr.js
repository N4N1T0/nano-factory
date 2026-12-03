// PR: resolución de menciones, bloque de contexto de entrega y apertura de la PR.

import { spawnSync } from 'node:child_process';
import { gh, ghJson, ghTry, listDir, readBaseFile } from './github.js';

const BOT = /@[A-Za-z0-9][A-Za-z0-9-]*\[bot\]/g;

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'factory',
  GIT_AUTHOR_EMAIL: 'factory@example.invalid',
  GIT_COMMITTER_NAME: 'factory',
  GIT_COMMITTER_EMAIL: 'factory@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(args, { cwd = process.cwd() } = {}) {
  const r = spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: 'utf8',
  });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function branchFor(number) {
  return `factory/issue-${number}`;
}

// Menciones de `pr.reviewers` con su origen: lista explícita, bots de los
// workflows (`auto`) o ninguna. Devuelve [{ mention, source }].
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

// Bloque "Entrega de la PR" que recibe el agente ship.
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

// Comprueba si ya hay una PR abierta cuya rama head es factory/issue-N.
export function prAbierta(config, number) {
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

// Valida el artefacto ship.json: title, body con `Closes #N` y las menciones
// configuradas en pr.reviewers. Devuelve una lista de problemas (vacía = válido).
export function validateShip(ship, { number, reviewers }) {
  const problemas = [];
  if (!ship || typeof ship !== 'object' || Array.isArray(ship)) {
    problemas.push('ship.json no es un objeto');
    return problemas;
  }
  if (!ship.title || !String(ship.title).trim()) {
    problemas.push('ship.json no tiene `title`');
  }
  if (!ship.body || !String(ship.body).trim()) {
    problemas.push('ship.json no tiene `body`');
  } else {
    const cuerpo = String(ship.body);
    if (!cuerpo.includes(`Closes #${number}`)) {
      problemas.push(`el cuerpo de la PR no incluye \`Closes #${number}\``);
    }
    for (const r of reviewers) {
      if (!cuerpo.includes(r)) {
        problemas.push(`el cuerpo de la PR no incluye la mención \`${r}\``);
      }
    }
  }
  return problemas;
}

// Commit, push y crea (o actualiza) la PR. Respeta pr.draft.
// Devuelve { number, url }.
export function openPr(config, issue, ship, { worktreeDir, force = false } = {}) {
  const number = issue.number;
  const branch = branchFor(number);
  const [owner] = config.repo.split('/');
  const head = `${owner}:${branch}`;

  const add = git(['add', '-A'], { cwd: worktreeDir });
  if (add.code !== 0) throw new Error(`no se pudo hacer git add: ${add.stderr}`);

  const commit = git(['commit', '-m', `factory: ${ship.title}`], { cwd: worktreeDir });
  if (commit.code !== 0) throw new Error(`no se pudo hacer commit: ${commit.stderr}`);

  const pushArgs = force
    ? ['push', '--force-with-lease', 'origin', branch]
    : ['push', 'origin', branch];
  const push = git(pushArgs, { cwd: worktreeDir });
  if (push.code !== 0) throw new Error(`no se pudo hacer push: ${push.stderr}`);

  const reviewers = resolveReviewers(config, { base: config.base });
  const existente = prAbierta(config, number);

  if (existente) {
    // `gh pr edit` no admite --reviewer: usa --add-reviewer (solo añade).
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

  const createArgs = [
    'pr',
    'create',
    '--title',
    String(ship.title),
    '--body',
    String(ship.body),
    '--base',
    config.base,
    '--head',
    head,
    ...reviewers.flatMap((r) => ['--reviewer', r.mention]),
  ];
  if (config.pr.draft) createArgs.push('--draft');
  // `gh pr create` no admite --json: imprime la URL de la PR en stdout.
  createArgs.push('-R', config.repo);
  const url = gh(createArgs).trim();
  const creado = ghJson(['pr', 'view', url, '-R', config.repo, '--json', 'number,url']);
  return { number: creado.number, url: creado.url };
}
