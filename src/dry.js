// Dry-run: muestra qué haría la factory con un issue sin cambiar nada.
// Solo lee: nunca toca labels, worktrees ni agentes.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { preflight, printChecks } from './doctor.js';
import { getIssue } from './github.js';
import { branchFor, prContext } from './pr.js';

export function dryRun(config, number, { cwd, out = console.log } = {}) {
  const issue = getIssue(config.repo, number);
  const { pipeline } = config;

  out(`Dry-run del issue #${issue.number}: ${issue.title}`);
  out(`  ${issue.url ?? ''}`.trimEnd());
  out('');
  out(
    `Repo: ${config.repo}  Base: ${config.base}  Rama: ${branchFor(issue.number)}  Harness: ${config.harness}`,
  );
  out(`Setup: ${pipeline.setup.length ? pipeline.setup.join(' && ') : '(ninguno)'}`);
  out('');
  out(
    `Pipeline (max_iterations: ${pipeline.max_iterations}, timeout por defecto: ${pipeline.step_timeout_minutes} min):`,
  );

  const width = Math.max(...pipeline.steps.map((s) => s.name.length));
  pipeline.steps.forEach((s, i) => {
    const what = s.type === 'agent' ? `agent ${s.agent}` : `command: ${s.command.join(' && ')}`;
    const extras = [];
    if (s.on_fail) extras.push(`on_fail → ${s.on_fail}`);
    if (s.timeout_minutes !== pipeline.step_timeout_minutes)
      extras.push(`timeout ${s.timeout_minutes} min`);
    if (s.pr) extras.push('abre la PR');
    out(
      `  ${i + 1}. ${s.name.padEnd(width)}  ${what}${extras.length ? `  [${extras.join(', ')}]` : ''}`,
    );
  });

  out('');

  const result = preflight(config);

  out('Menciones (pr.reviewers):');
  if (result.reviewers.length === 0) out('  (ninguna)');
  else for (const r of result.reviewers) out(`  ${r.mention}  ← ${r.source}`);
  out('');

  const templatePath = join(cwd, config.pr.template);
  if (existsSync(templatePath)) {
    out(`Plantilla de PR (${config.pr.template}):`);
    out(indent(readFileSync(templatePath, 'utf8').trimEnd()));
  } else {
    out(`Plantilla de PR: no existe ${config.pr.template}`);
  }
  out('');

  const ctx = prContext(config, issue, result.reviewers);
  out('Entrega de la PR (contexto que recibirá ship):');
  out(`  issue: #${ctx.issue}`);
  out(`  rama: ${ctx.branch}`);
  out(`  base: ${ctx.base}`);
  out(`  plantilla: ${ctx.template}`);
  out(`  draft: ${ctx.draft}`);
  out(`  menciones: ${ctx.reviewers.length ? ctx.reviewers.join(', ') : '(ninguna)'}`);
  out('');

  printChecks(result.checks, out);
  out('');
  out(result.ok ? 'Dry-run: preflight correcto.' : 'Dry-run: el preflight tiene fallos.');
  out('Dry-run: no se ha cambiado nada.');

  return result.ok;
}

function indent(text) {
  return text
    .split(/\r?\n/)
    .map((l) => (l ? `  | ${l}` : '  |'))
    .join('\n');
}
