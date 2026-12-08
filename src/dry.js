// Dry-run: shows what the factory would do with an issue without changing anything.
// Read-only: never touches labels, worktrees or agents.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { preflight, printChecks } from './doctor.js';
import { getIssue } from './github.js';
import { branchFor, prContext } from './pr.js';
import { separatorLine } from './run.js';

export function dryRun(config, number, { cwd, out = console.log } = {}) {
  const issue = getIssue(config.repo, number);
  const { pipeline } = config;

  if (config.output.separator) out(separatorLine(issue));
  out(`Dry-run of issue #${issue.number}: ${issue.title}`);
  out(`  ${issue.url ?? ''}`.trimEnd());
  out('');
  out(
    `Repo: ${config.repo}  Base: ${config.base}  Branch: ${branchFor(issue.number)}  Harness: ${config.harness}`,
  );
  out(`Setup: ${pipeline.setup.length ? pipeline.setup.join(' && ') : '(none)'}`);
  out('');
  out(
    `Pipeline (max_iterations: ${pipeline.max_iterations}, default timeout: ${pipeline.step_timeout_minutes} min):`,
  );

  const width = Math.max(...pipeline.steps.map((s) => s.name.length));
  pipeline.steps.forEach((s, i) => {
    const what = s.type === 'agent' ? `agent ${s.agent}` : `command: ${s.command.join(' && ')}`;
    const extras = [];
    if (s.on_fail) extras.push(`on_fail → ${s.on_fail}`);
    if (s.timeout_minutes !== pipeline.step_timeout_minutes)
      extras.push(`timeout ${s.timeout_minutes} min`);
    if (s.pr) extras.push('opens the PR');
    out(
      `  ${i + 1}. ${s.name.padEnd(width)}  ${what}${extras.length ? `  [${extras.join(', ')}]` : ''}`,
    );
  });

  out('');

  const result = preflight(config);

  out('Mentions (pr.reviewers):');
  if (result.reviewers.length === 0) out('  (none)');
  else for (const r of result.reviewers) out(`  ${r.mention}  ← ${r.source}`);
  out('');

  const templatePath = join(cwd, config.pr.template);
  if (existsSync(templatePath)) {
    out(`PR template (${config.pr.template}):`);
    out(indent(readFileSync(templatePath, 'utf8').trimEnd()));
  } else {
    out(`PR template: ${config.pr.template} does not exist`);
  }
  out('');

  const ctx = prContext(config, issue, result.reviewers);
  out('PR delivery (context that ship will receive):');
  out(`  issue: #${ctx.issue}`);
  out(`  branch: ${ctx.branch}`);
  out(`  base: ${ctx.base}`);
  out(`  template: ${ctx.template}`);
  out(`  draft: ${ctx.draft}`);
  out(`  mentions: ${ctx.reviewers.length ? ctx.reviewers.join(', ') : '(none)'}`);
  out('');

  printChecks(result.checks, out);
  out('');
  out(result.ok ? 'Dry-run: preflight passed.' : 'Dry-run: preflight has failures.');
  out('Dry-run: nothing has been changed.');

  return result.ok;
}

function indent(text) {
  return text
    .split(/\r?\n/)
    .map((l) => (l ? `  | ${l}` : '  |'))
    .join('\n');
}
