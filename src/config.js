// Loading and validation of factory.yaml.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { templateProblem } from './harnesses/custom.js';

export const CONFIG_FILE = 'factory.yaml';

export const HARNESSES = ['claude', 'codex', 'custom'];

export const DEFAULT_LABELS = {
  ready: 'factory-ready',
  in_progress: 'factory-in-progress',
  needs_info: 'factory-needs-info',
  review: 'factory-review',
  failed: 'factory-failed',
};

export const DEFAULT_STEPS = [
  { name: 'triage', agent: 'triage', needs_info: true },
  { name: 'research', agent: 'research' },
  { name: 'implement', agent: 'implement' },
  { name: 'review', agent: 'review', on_fail: 'implement', read_only: true, scope: 'research' },
  { name: 'gates', command: ['npm test'], on_fail: 'implement' },
  { name: 'ship', agent: 'ship', pr: true },
];

const DEFAULTS = {
  base: 'main',
  poll_seconds: 60,
  workdir: '.factory/work',
  harness: 'claude',
  max_iterations: 3,
  step_timeout_minutes: 30,
  pr_template: '.factory/pr-template.md',
};

// Cleanup of worktrees and branches of issues with merged PRs. Disabled by default.
const CLEANUP_DEFAULTS = {
  enabled: false,
  worktrees: true,
  local_branches: true,
  remote_branches: true,
  after_hours: 24,
  interval_minutes: 60,
};

// Retro: a look back over finished executions that proposes improvements as a PR. Disabled by default.
export const RETRO_DEFAULTS = { enabled: false, every: 10, agent: 'retro' };

const OUTPUT_DEFAULTS = { verbose: true, separator: false };

const TOP_KEYS = [
  'repo',
  'base',
  'poll_seconds',
  'workdir',
  'harness',
  'harness_command',
  'labels',
  'pipeline',
  'pr',
  'cleanup',
  'retro',
  'output',
];
const PIPELINE_KEYS = ['max_iterations', 'step_timeout_minutes', 'setup', 'steps'];
const STEP_KEYS = [
  'name',
  'agent',
  'command',
  'on_fail',
  'timeout_minutes',
  'pr',
  'read_only',
  'scope',
  'needs_info',
  'require_evidence',
];
const PR_KEYS = ['template', 'draft', 'reviewers'];

// Keys that existed in earlier versions of the design.
const REMOVED_KEYS = {
  agents:
    'the `agents` block no longer exists: each agent file is in the harness folder and its adapter generates the command',
  concurrency: '`concurrency` no longer exists: v1 processes one issue at a time',
};

const MENTION = /^@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\[bot\])?$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const STEP_NAME = /^[a-z0-9][a-z0-9_-]*$/;

export class ConfigError extends Error {
  constructor(problems) {
    super(`factory.yaml is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export function loadConfig(cwd) {
  const file = join(cwd, CONFIG_FILE);
  if (!existsSync(file)) {
    throw new ConfigError([`${CONFIG_FILE} does not exist in ${cwd}; run \`factory init\``]);
  }
  let raw;
  try {
    raw = parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ConfigError([`invalid YAML: ${err.message.split('\n')[0]}`]);
  }
  return normalizeConfig(raw);
}

export function normalizeConfig(raw) {
  const problems = [];
  if (!isObject(raw)) throw new ConfigError(['the file must be a YAML map']);

  unknownKeys(raw, TOP_KEYS, '', problems);

  const repo = raw.repo;
  if (typeof repo !== 'string' || !REPO.test(repo)) {
    problems.push('`repo` is required and must have the form owner/repo');
  }

  const base = optString(raw, 'base', DEFAULTS.base, problems);
  const workdir = optString(raw, 'workdir', DEFAULTS.workdir, problems);
  const poll_seconds = optPositive(raw, 'poll_seconds', DEFAULTS.poll_seconds, problems, {
    integer: true,
  });

  const harness = raw.harness ?? DEFAULTS.harness;
  if (!HARNESSES.includes(harness)) {
    problems.push(`\`harness\` must be one of: ${HARNESSES.join(', ')}`);
  }
  const harness_command = normalizeHarnessCommand(raw.harness_command, harness, problems);

  const labels = normalizeLabels(raw.labels, problems);
  const pipeline = normalizePipeline(raw.pipeline, problems);
  const pr = normalizePr(raw.pr, problems);
  const cleanup = normalizeCleanup(raw.cleanup, problems);
  const retro = normalizeRetro(raw.retro, problems);
  const output = normalizeOutput(raw.output, problems);

  if (problems.length) throw new ConfigError(problems);
  return {
    repo,
    base,
    poll_seconds,
    workdir,
    harness,
    harness_command,
    labels,
    pipeline,
    pr,
    cleanup,
    retro,
    output,
  };
}

// `harness_command` is required with `harness: custom` and is not valid with any other harness.
function normalizeHarnessCommand(raw, harness, problems) {
  // An unknown harness already has its own error: nothing more is added.
  if (!HARNESSES.includes(harness)) return null;
  if (raw === undefined || raw === null) {
    if (harness === 'custom')
      problems.push('`harness: custom` needs `harness_command`: the agent command template');
    return null;
  }
  if (harness !== 'custom') {
    problems.push('`harness_command` is only valid with `harness: custom`');
    return null;
  }
  const problem = templateProblem(raw);
  if (problem) {
    problems.push(`\`harness_command\`: ${problem}`);
    return null;
  }
  return raw;
}

function normalizeLabels(raw, problems) {
  if (raw === undefined) return { ...DEFAULT_LABELS };
  if (!isObject(raw)) {
    problems.push('`labels` must be a map');
    return { ...DEFAULT_LABELS };
  }
  unknownKeys(raw, Object.keys(DEFAULT_LABELS), 'labels.', problems);
  const labels = { ...DEFAULT_LABELS };
  for (const key of Object.keys(DEFAULT_LABELS)) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'string' || !raw[key].trim())
      problems.push(`\`labels.${key}\` must be a non-empty string`);
    else labels[key] = raw[key];
  }
  const seen = new Map();
  for (const [key, name] of Object.entries(labels)) {
    const lower = name.toLowerCase();
    if (seen.has(lower))
      problems.push(
        `\`labels.${key}\` repeats the label of \`labels.${seen.get(lower)}\` (GitHub is case-insensitive)`,
      );
    else seen.set(lower, key);
  }
  return labels;
}

function normalizeCleanup(raw, problems) {
  if (raw === undefined) return { ...CLEANUP_DEFAULTS };
  if (!isObject(raw)) {
    problems.push('`cleanup` must be a map');
    return { ...CLEANUP_DEFAULTS };
  }
  unknownKeys(raw, Object.keys(CLEANUP_DEFAULTS), 'cleanup.', problems);
  const out = { ...CLEANUP_DEFAULTS };
  for (const key of ['enabled', 'worktrees', 'local_branches', 'remote_branches']) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') problems.push(`\`cleanup.${key}\` must be true or false`);
    else out[key] = raw[key];
  }
  out.after_hours = optPositive(raw, 'after_hours', CLEANUP_DEFAULTS.after_hours, problems, {
    allowZero: true,
    path: 'cleanup.',
  });
  out.interval_minutes = optPositive(
    raw,
    'interval_minutes',
    CLEANUP_DEFAULTS.interval_minutes,
    problems,
    { integer: true, path: 'cleanup.' },
  );
  return out;
}

function normalizeRetro(raw, problems) {
  if (raw === undefined) return { ...RETRO_DEFAULTS };
  if (!isObject(raw)) {
    problems.push('`retro` must be a map');
    return { ...RETRO_DEFAULTS };
  }
  unknownKeys(raw, Object.keys(RETRO_DEFAULTS), 'retro.', problems);
  let enabled = RETRO_DEFAULTS.enabled;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled === 'boolean') enabled = raw.enabled;
    else problems.push('`retro.enabled` must be true or false');
  }
  return {
    enabled,
    every: optPositive(raw, 'every', RETRO_DEFAULTS.every, problems, {
      integer: true,
      path: 'retro.',
    }),
    agent: optString(raw, 'agent', RETRO_DEFAULTS.agent, problems, 'retro.'),
  };
}

function normalizeOutput(raw, problems) {
  if (raw === undefined) return { ...OUTPUT_DEFAULTS };
  if (!isObject(raw)) {
    problems.push('`output` must be a map');
    return { ...OUTPUT_DEFAULTS };
  }
  unknownKeys(raw, Object.keys(OUTPUT_DEFAULTS), 'output.', problems);
  const out = { ...OUTPUT_DEFAULTS };
  for (const key of Object.keys(OUTPUT_DEFAULTS)) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') problems.push(`\`output.${key}\` must be true or false`);
    else out[key] = raw[key];
  }
  return out;
}

function normalizePipeline(raw, problems) {
  const p = raw ?? {};
  if (!isObject(p)) {
    problems.push('`pipeline` must be a map');
    return null;
  }
  unknownKeys(p, PIPELINE_KEYS, 'pipeline.', problems);

  const max_iterations = optPositive(p, 'max_iterations', DEFAULTS.max_iterations, problems, {
    integer: true,
    allowZero: true,
    path: 'pipeline.',
  });
  const step_timeout_minutes = optPositive(
    p,
    'step_timeout_minutes',
    DEFAULTS.step_timeout_minutes,
    problems,
    {
      path: 'pipeline.',
    },
  );

  let setup = [];
  if (p.setup !== undefined) {
    if (isStringList(p.setup)) setup = [...p.setup];
    else problems.push('`pipeline.setup` must be a list of commands (non-empty strings)');
  }

  const rawSteps = p.steps ?? DEFAULT_STEPS;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    problems.push('`pipeline.steps` must be a list with at least one step');
    return { max_iterations, step_timeout_minutes, setup, steps: [] };
  }

  const steps = [];
  const names = new Set();
  rawSteps.forEach((s, i) => {
    const where = `pipeline.steps[${i}]`;
    if (!isObject(s)) {
      problems.push(`\`${where}\` must be a map`);
      return;
    }
    unknownKeys(s, STEP_KEYS, `${where}.`, problems);
    const label = typeof s.name === 'string' ? `step \`${s.name}\`` : `\`${where}\``;

    if (typeof s.name !== 'string' || !STEP_NAME.test(s.name)) {
      problems.push(`${label}: \`name\` is required (lowercase letters, digits, - or _)`);
    } else if (names.has(s.name)) {
      problems.push(`${label}: duplicate name; step names must be unique`);
    }

    const hasAgent = s.agent !== undefined;
    const hasCommand = s.command !== undefined;
    let type = null;
    if (hasAgent && hasCommand)
      problems.push(`${label}: has both \`agent\` and \`command\`; use only one`);
    else if (!hasAgent && !hasCommand) problems.push(`${label}: needs \`agent\` or \`command\``);
    else if (hasAgent) {
      if (typeof s.agent !== 'string' || !s.agent.trim())
        problems.push(`${label}: \`agent\` must be an agent name`);
      else type = 'agent';
    } else if (isStringList(s.command)) type = 'command';
    else problems.push(`${label}: \`command\` must be a list of commands (non-empty strings)`);

    if (s.on_fail !== undefined && !names.has(s.on_fail)) {
      problems.push(
        `${label}: \`on_fail\` must point to an earlier step (\`${s.on_fail}\` is not one)`,
      );
    }

    if (
      s.timeout_minutes !== undefined &&
      !(typeof s.timeout_minutes === 'number' && s.timeout_minutes > 0)
    ) {
      problems.push(`${label}: \`timeout_minutes\` must be a number greater than 0`);
    }

    if (s.pr !== undefined && typeof s.pr !== 'boolean')
      problems.push(`${label}: \`pr\` must be true or false`);
    if (s.pr === true && type === 'command')
      problems.push(`${label}: \`pr: true\` is only valid in an \`agent\` step`);

    for (const key of ['read_only', 'needs_info', 'require_evidence']) {
      if (s[key] !== undefined && typeof s[key] !== 'boolean')
        problems.push(`${label}: \`${key}\` must be true or false`);
      if (s[key] === true && type === 'command')
        problems.push(`${label}: \`${key}: true\` is only valid in an \`agent\` step`);
    }
    if (s.scope !== undefined && !names.has(s.scope)) {
      problems.push(
        `${label}: \`scope\` must point to an earlier step (\`${s.scope}\` is not one)`,
      );
    }

    if (typeof s.name === 'string') names.add(s.name);
    steps.push({
      name: s.name,
      type,
      ...(type === 'agent' ? { agent: s.agent } : {}),
      ...(type === 'command' ? { command: [...s.command] } : {}),
      on_fail: s.on_fail ?? null,
      timeout_minutes: s.timeout_minutes ?? step_timeout_minutes,
      pr: s.pr === true,
      read_only: s.read_only === true,
      needs_info: s.needs_info === true,
      require_evidence: s.require_evidence === true,
      scope: s.scope ?? null,
    });
  });

  const prSteps = steps.filter((s) => s.pr);
  if (prSteps.length > 1) {
    problems.push(
      `only one step can have \`pr: true\` (there are ${prSteps.length}: ${prSteps.map((s) => s.name).join(', ')})`,
    );
  }

  return { max_iterations, step_timeout_minutes, setup, steps };
}

function normalizePr(raw, problems) {
  const p = raw ?? {};
  if (!isObject(p)) {
    problems.push('`pr` must be a map');
    return null;
  }
  unknownKeys(p, PR_KEYS, 'pr.', problems);
  const template = optString(p, 'template', DEFAULTS.pr_template, problems, 'pr.');
  let draft = false;
  if (p.draft !== undefined) {
    if (typeof p.draft === 'boolean') draft = p.draft;
    else problems.push('`pr.draft` must be true or false');
  }

  let reviewers = 'none';
  const r = p.reviewers;
  if (r === undefined || r === 'none') reviewers = 'none';
  else if (r === 'auto') reviewers = 'auto';
  else if (Array.isArray(r)) {
    const bad = r.filter((m) => typeof m !== 'string' || !MENTION.test(m));
    if (bad.length) {
      problems.push(
        `\`pr.reviewers\`: mentions not in @user format: ${bad.map((m) => JSON.stringify(m)).join(', ')} (in YAML they go in quotes)`,
      );
    } else reviewers = [...new Set(r)];
  } else {
    problems.push('`pr.reviewers` must be `auto`, `none` or a list of mentions "@user"');
  }
  return { template, draft, reviewers };
}

function unknownKeys(obj, allowed, prefix, problems) {
  for (const key of Object.keys(obj)) {
    if (allowed.includes(key)) continue;
    if (!prefix && REMOVED_KEYS[key]) problems.push(REMOVED_KEYS[key]);
    else problems.push(`unknown key \`${prefix}${key}\``);
  }
}

function optString(obj, key, def, problems, path = '') {
  if (obj[key] === undefined) return def;
  if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key];
  problems.push(`\`${path}${key}\` must be a non-empty string`);
  return def;
}

function optPositive(
  obj,
  key,
  def,
  problems,
  { integer = false, allowZero = false, path = '' } = {},
) {
  const v = obj[key];
  if (v === undefined) return def;
  const ok =
    typeof v === 'number' &&
    Number.isFinite(v) &&
    (allowZero ? v >= 0 : v > 0) &&
    (!integer || Number.isInteger(v));
  if (ok) return v;
  problems.push(
    `\`${path}${key}\` must be a ${integer ? 'whole ' : ''}number ${allowZero ? '>= 0' : '> 0'}`,
  );
  return def;
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isStringList(v) {
  return Array.isArray(v) && v.length > 0 && v.every((c) => typeof c === 'string' && c.trim());
}
