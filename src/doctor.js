// Preflight: checks that the factory can work and presents the result.

import {
  branchExists,
  getLogin,
  isCollaborator,
  listLabels,
  readBaseFile,
  repoInfo,
  userExists,
} from './github.js';
import { harness as adapterFor, agentDir } from './harnesses/index.js';
import { GITATTRIBUTES_CONTENT, hasEolRule } from './init.js';
import { resolveReviewers } from './pr.js';

const GITATTRIBUTES_RULE = GITATTRIBUTES_CONTENT.trim();

export function preflight(config) {
  const checks = [];
  const repo = config.repo;
  const base = config.base;

  // An unverified harness works, but its behaviour is not tested: a warning is shown.
  if (adapterFor(config.harness)?.verified === false) {
    checks.push({
      status: 'warn',
      text: `harness ${config.harness} not verified: its behaviour is not tested`,
    });
  }

  run(
    checks,
    () => ({ status: 'ok', text: `gh authenticated as ${getLogin()}` }),
    (err) => `gh not available: ${err.message}`,
  );

  run(
    checks,
    () => {
      const info = repoInfo(repo);
      return info.permissions?.push
        ? { status: 'ok', text: `access and push permission to ${repo}` }
        : { status: 'fail', text: `no push permission to ${repo}` };
    },
    (err) => `no access to ${repo}: ${err.message}`,
  );

  run(
    checks,
    () =>
      branchExists(repo, base)
        ? { status: 'ok', text: `base branch ${base} exists` }
        : { status: 'fail', text: `base branch ${base} does not exist` },
    (err) => `could not check the base branch: ${err.message}`,
  );

  run(
    checks,
    () => {
      const missing = missingLabelNames(config);
      return missing.length === 0
        ? { status: 'ok', text: 'labels configured' }
        : {
            status: 'warn',
            text: `missing labels: ${missing.join(', ')} (run \`factory labels\`)`,
          };
    },
    () => ({ status: 'warn', text: 'could not check the labels' }),
  );

  run(
    checks,
    () =>
      readBaseFile(repo, config.pr.template, base) !== null
        ? { status: 'ok', text: `PR template in the base branch (${config.pr.template})` }
        : {
            status: 'fail',
            text: `PR template ${config.pr.template} is missing from the base branch`,
          },
    (err) => `could not check the PR template: ${err.message}`,
  );

  // Without the rule in the base branch, worktrees do not see it and the line ending is not pinned.
  run(
    checks,
    () => {
      const content = readBaseFile(repo, '.gitattributes', base);
      if (content === null) {
        return {
          status: 'fail',
          text: `.gitattributes is missing from the base branch (run \`factory init\` and commit .gitattributes to ${base})`,
        };
      }
      return hasEolRule(content)
        ? { status: 'ok', text: '.gitattributes in the base branch sets eol=lf and text=auto' }
        : {
            status: 'fail',
            text: `.gitattributes in the base branch does not set eol=lf and text=auto: add \`${GITATTRIBUTES_RULE}\` at the top of the file (at the end, the \`*\` rule would override the binary rules; factory init does not overwrite it if it already exists) and commit .gitattributes to ${base}`,
          };
    },
    (err) => `could not check .gitattributes: ${err.message}`,
  );

  const dir = agentDir(config.harness);
  if (dir) {
    run(
      checks,
      () => {
        const used = config.pipeline.steps.filter((s) => s.type === 'agent').map((s) => s.agent);
        if (config.retro.enabled) used.push(config.retro.agent);
        const agents = [...new Set(used)];
        const missing = agents.filter((a) => readBaseFile(repo, `${dir}/${a}.md`, base) === null);
        return missing.length === 0
          ? { status: 'ok', text: `agents in the base branch (${agents.length})` }
          : {
              status: 'fail',
              text: `missing agents in the base branch: ${missing
                .map((a) => `${dir}/${a}.md`)
                .join(', ')}`,
            };
      },
      (err) => `could not check the agents: ${err.message}`,
    );
  }

  let reviewers = [];
  try {
    reviewers = resolveReviewers(config, { base });
  } catch (err) {
    checks.push({ status: 'warn', text: `could not resolve the mentions: ${err.message}` });
  }
  for (const r of reviewers) checks.push(mentionCheck(repo, r));

  return { checks, reviewers, ok: !checks.some((c) => c.status === 'fail') };
}

function run(checks, fn, onError) {
  try {
    checks.push(fn());
  } catch (err) {
    const e = onError ? onError(err) : err.message;
    checks.push(typeof e === 'string' ? { status: 'fail', text: e } : e);
  }
}

function missingLabelNames(config) {
  const have = new Set(listLabels(config.repo).map((l) => l.name.toLowerCase()));
  return Object.values(config.labels).filter((name) => !have.has(name.toLowerCase()));
}

function mentionCheck(repo, r) {
  const login = r.mention.slice(1);
  try {
    if (!userExists(login)) {
      return { status: 'warn', text: `${r.mention}: not a user (app or bot?)` };
    }
    if (!isCollaborator(repo, login)) {
      return { status: 'warn', text: `${r.mention}: not a collaborator of ${repo}` };
    }
    return { status: 'ok', text: `${r.mention}: user and collaborator` };
  } catch (err) {
    return { status: 'warn', text: `${r.mention}: could not check (${err.message})` };
  }
}

export function printChecks(checks, out = console.log) {
  out('Preflight:');
  for (const c of checks) out(`  ${mark(c.status)} ${c.text}`);
  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  const parts = fails === 0 ? ['no failures'] : [`${fails} failure${s(fails)}`];
  if (warns) parts.push(`${warns} warning${s(warns)}`);
  out(`Result: ${parts.join(', ')}.`);
}

function mark(status) {
  return status === 'ok' ? '✓' : status === 'fail' ? '✗' : '⚠';
}

function s(n) {
  return n === 1 ? '' : 's';
}
