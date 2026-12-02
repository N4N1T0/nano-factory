// PR: resolución de menciones y bloque de contexto de entrega.
// La apertura de la PR (openPr) llega con #8.

import { listDir, readBaseFile } from './github.js';

const BOT = /@[A-Za-z0-9][A-Za-z0-9-]*\[bot\]/g;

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
