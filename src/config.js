// Carga y validación de factory.yaml.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { plantillaProblema } from './harnesses/custom.js';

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

// Limpieza de worktrees y ramas de issues con PR mergeada. Desactivada por defecto.
const CLEANUP_DEFAULTS = {
  enabled: false,
  worktrees: true,
  local_branches: true,
  remote_branches: true,
  after_hours: 24,
  interval_minutes: 60,
};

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
];
const PR_KEYS = ['template', 'draft', 'reviewers'];

// Claves que existieron en versiones anteriores del diseño.
const REMOVED_KEYS = {
  agents:
    'el bloque `agents` ya no existe: el archivo de cada agente está en la carpeta del harness y el comando lo genera su adaptador',
  concurrency: '`concurrency` ya no existe: v1 procesa un issue a la vez',
};

const MENTION = /^@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\[bot\])?$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const STEP_NAME = /^[a-z0-9][a-z0-9_-]*$/;

export class ConfigError extends Error {
  constructor(problems) {
    super(`factory.yaml no es válido:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export function loadConfig(cwd) {
  const file = join(cwd, CONFIG_FILE);
  if (!existsSync(file)) {
    throw new ConfigError([`no existe ${CONFIG_FILE} en ${cwd}; ejecuta \`factory init\``]);
  }
  let raw;
  try {
    raw = parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ConfigError([`YAML inválido: ${err.message.split('\n')[0]}`]);
  }
  return normalizeConfig(raw);
}

export function normalizeConfig(raw) {
  const problems = [];
  if (!isObject(raw)) throw new ConfigError(['el archivo debe ser un mapa YAML']);

  unknownKeys(raw, TOP_KEYS, '', problems);

  const repo = raw.repo;
  if (typeof repo !== 'string' || !REPO.test(repo)) {
    problems.push('`repo` es obligatorio y debe tener la forma owner/repo');
  }

  const base = optString(raw, 'base', DEFAULTS.base, problems);
  const workdir = optString(raw, 'workdir', DEFAULTS.workdir, problems);
  const poll_seconds = optPositive(raw, 'poll_seconds', DEFAULTS.poll_seconds, problems, {
    integer: true,
  });

  const harness = raw.harness ?? DEFAULTS.harness;
  if (!HARNESSES.includes(harness)) {
    problems.push(`\`harness\` debe ser uno de: ${HARNESSES.join(', ')}`);
  }
  const harness_command = normalizeHarnessCommand(raw.harness_command, harness, problems);

  const labels = normalizeLabels(raw.labels, problems);
  const pipeline = normalizePipeline(raw.pipeline, problems);
  const pr = normalizePr(raw.pr, problems);
  const cleanup = normalizeCleanup(raw.cleanup, problems);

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
  };
}

// `harness_command` es obligatorio con `harness: custom` y no vale con ningún otro.
function normalizeHarnessCommand(raw, harness, problems) {
  // Un harness desconocido ya tiene su propio error: no se añaden más.
  if (!HARNESSES.includes(harness)) return null;
  if (raw === undefined || raw === null) {
    if (harness === 'custom')
      problems.push(
        '`harness: custom` necesita `harness_command`: la plantilla de comando del agente',
      );
    return null;
  }
  if (harness !== 'custom') {
    problems.push('`harness_command` solo vale con `harness: custom`');
    return null;
  }
  const problema = plantillaProblema(raw);
  if (problema) {
    problems.push(`\`harness_command\`: ${problema}`);
    return null;
  }
  return raw;
}

function normalizeLabels(raw, problems) {
  if (raw === undefined) return { ...DEFAULT_LABELS };
  if (!isObject(raw)) {
    problems.push('`labels` debe ser un mapa');
    return { ...DEFAULT_LABELS };
  }
  unknownKeys(raw, Object.keys(DEFAULT_LABELS), 'labels.', problems);
  const labels = { ...DEFAULT_LABELS };
  for (const key of Object.keys(DEFAULT_LABELS)) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'string' || !raw[key].trim())
      problems.push(`\`labels.${key}\` debe ser un texto no vacío`);
    else labels[key] = raw[key];
  }
  const seen = new Map();
  for (const [key, name] of Object.entries(labels)) {
    const lower = name.toLowerCase();
    if (seen.has(lower))
      problems.push(
        `\`labels.${key}\` repite el label de \`labels.${seen.get(lower)}\` (GitHub no distingue mayúsculas)`,
      );
    else seen.set(lower, key);
  }
  return labels;
}

function normalizeCleanup(raw, problems) {
  if (raw === undefined) return { ...CLEANUP_DEFAULTS };
  if (!isObject(raw)) {
    problems.push('`cleanup` debe ser un mapa');
    return { ...CLEANUP_DEFAULTS };
  }
  unknownKeys(raw, Object.keys(CLEANUP_DEFAULTS), 'cleanup.', problems);
  const out = { ...CLEANUP_DEFAULTS };
  for (const key of ['enabled', 'worktrees', 'local_branches', 'remote_branches']) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') problems.push(`\`cleanup.${key}\` debe ser true o false`);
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

function normalizePipeline(raw, problems) {
  const p = raw ?? {};
  if (!isObject(p)) {
    problems.push('`pipeline` debe ser un mapa');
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
    else problems.push('`pipeline.setup` debe ser una lista de comandos (textos no vacíos)');
  }

  const rawSteps = p.steps ?? DEFAULT_STEPS;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    problems.push('`pipeline.steps` debe ser una lista con al menos un paso');
    return { max_iterations, step_timeout_minutes, setup, steps: [] };
  }

  const steps = [];
  const names = new Set();
  rawSteps.forEach((s, i) => {
    const where = `pipeline.steps[${i}]`;
    if (!isObject(s)) {
      problems.push(`\`${where}\` debe ser un mapa`);
      return;
    }
    unknownKeys(s, STEP_KEYS, `${where}.`, problems);
    const label = typeof s.name === 'string' ? `paso \`${s.name}\`` : `\`${where}\``;

    if (typeof s.name !== 'string' || !STEP_NAME.test(s.name)) {
      problems.push(`${label}: \`name\` es obligatorio (minúsculas, números, - o _)`);
    } else if (names.has(s.name)) {
      problems.push(`${label}: nombre repetido; los nombres de paso deben ser únicos`);
    }

    const hasAgent = s.agent !== undefined;
    const hasCommand = s.command !== undefined;
    let type = null;
    if (hasAgent && hasCommand)
      problems.push(`${label}: tiene \`agent\` y \`command\` a la vez; usa solo uno`);
    else if (!hasAgent && !hasCommand) problems.push(`${label}: necesita \`agent\` o \`command\``);
    else if (hasAgent) {
      if (typeof s.agent !== 'string' || !s.agent.trim())
        problems.push(`${label}: \`agent\` debe ser un nombre de agente`);
      else type = 'agent';
    } else if (isStringList(s.command)) type = 'command';
    else problems.push(`${label}: \`command\` debe ser una lista de comandos (textos no vacíos)`);

    if (s.on_fail !== undefined && !names.has(s.on_fail)) {
      problems.push(
        `${label}: \`on_fail\` debe apuntar a un paso anterior (\`${s.on_fail}\` no lo es)`,
      );
    }

    if (
      s.timeout_minutes !== undefined &&
      !(typeof s.timeout_minutes === 'number' && s.timeout_minutes > 0)
    ) {
      problems.push(`${label}: \`timeout_minutes\` debe ser un número mayor que 0`);
    }

    if (s.pr !== undefined && typeof s.pr !== 'boolean')
      problems.push(`${label}: \`pr\` debe ser true o false`);
    if (s.pr === true && type === 'command')
      problems.push(`${label}: \`pr: true\` solo vale en un paso \`agent\``);

    for (const key of ['read_only', 'needs_info']) {
      if (s[key] !== undefined && typeof s[key] !== 'boolean')
        problems.push(`${label}: \`${key}\` debe ser true o false`);
      if (s[key] === true && type === 'command')
        problems.push(`${label}: \`${key}: true\` solo vale en un paso \`agent\``);
    }
    if (s.scope !== undefined && !names.has(s.scope)) {
      problems.push(
        `${label}: \`scope\` debe apuntar a un paso anterior (\`${s.scope}\` no lo es)`,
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
      scope: s.scope ?? null,
    });
  });

  const prSteps = steps.filter((s) => s.pr);
  if (prSteps.length > 1) {
    problems.push(
      `solo un paso puede tener \`pr: true\` (hay ${prSteps.length}: ${prSteps.map((s) => s.name).join(', ')})`,
    );
  }

  return { max_iterations, step_timeout_minutes, setup, steps };
}

function normalizePr(raw, problems) {
  const p = raw ?? {};
  if (!isObject(p)) {
    problems.push('`pr` debe ser un mapa');
    return null;
  }
  unknownKeys(p, PR_KEYS, 'pr.', problems);
  const template = optString(p, 'template', DEFAULTS.pr_template, problems, 'pr.');
  let draft = false;
  if (p.draft !== undefined) {
    if (typeof p.draft === 'boolean') draft = p.draft;
    else problems.push('`pr.draft` debe ser true o false');
  }

  let reviewers = 'none';
  const r = p.reviewers;
  if (r === undefined || r === 'none') reviewers = 'none';
  else if (r === 'auto') reviewers = 'auto';
  else if (Array.isArray(r)) {
    const bad = r.filter((m) => typeof m !== 'string' || !MENTION.test(m));
    if (bad.length) {
      problems.push(
        `\`pr.reviewers\`: menciones sin formato @usuario: ${bad.map((m) => JSON.stringify(m)).join(', ')} (en YAML van entre comillas)`,
      );
    } else reviewers = [...new Set(r)];
  } else {
    problems.push('`pr.reviewers` debe ser `auto`, `none` o una lista de menciones "@usuario"');
  }
  return { template, draft, reviewers };
}

function unknownKeys(obj, allowed, prefix, problems) {
  for (const key of Object.keys(obj)) {
    if (allowed.includes(key)) continue;
    if (!prefix && REMOVED_KEYS[key]) problems.push(REMOVED_KEYS[key]);
    else problems.push(`clave desconocida \`${prefix}${key}\``);
  }
}

function optString(obj, key, def, problems, path = '') {
  if (obj[key] === undefined) return def;
  if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key];
  problems.push(`\`${path}${key}\` debe ser un texto no vacío`);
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
    `\`${path}${key}\` debe ser un número ${integer ? 'entero ' : ''}${allowZero ? '>= 0' : '> 0'}`,
  );
  return def;
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isStringList(v) {
  return Array.isArray(v) && v.length > 0 && v.every((c) => typeof c === 'string' && c.trim());
}
