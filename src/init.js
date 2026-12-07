// `factory init` wizard: leaves a repo ready for `factory start`.
// Asks for the harness, repo, setup commands, gates and, with `custom`, the command template;
// writes factory.yaml, copies the default agents and skills, generates the Claude permissions,
// copies the PR template, updates .gitignore, writes .gitattributes and creates the missing labels.
// In an already configured repo it does not ask or rewrite factory.yaml: it only creates what is missing.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

import { CONFIG_FILE, DEFAULT_LABELS, HARNESSES, loadConfig } from './config.js';
import { templateProblem } from './harnesses/custom.js';
import { agentDir, harness as resolver } from './harnesses/index.js';
import { ensureLabels } from './labels.js';

const PKG_ROOT = join(dirname(dirname(fileURLToPath(import.meta.url))));
const TEMPLATES_DIR = join(PKG_ROOT, 'templates');
const AGENT_TEMPLATES = join(TEMPLATES_DIR, 'agents');
const SKILL_TEMPLATES = join(TEMPLATES_DIR, 'skills');
const PR_TEMPLATE = join(TEMPLATES_DIR, 'pr-template.md');

// Relative paths (with /) of all the files in a folder, at any depth.
function archivosDe(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...archivosDe(abs, base));
    else out.push(relative(base, abs).split(sep).join(posix.sep));
  }
  return out;
}

const GITIGNORE_ADDITIONS = ['.factory/*', '!.factory/pr-template.md'];

const PR_TEMPLATE_DEST = '.factory/pr-template.md';

// Fixed line ending: the repo stores LF and checkout respects it even with core.autocrlf=true (issue #39).
const GITATTRIBUTES_DEST = '.gitattributes';
export const GITATTRIBUTES_CONTENT = '* text=auto eol=lf\n';

// Harness proposed if nothing is answered.
const HARNESS_POR_DEFECTO = 'claude';

// Default steps. The `setup` and `gates` commands are asked from the user.
export function defaultSteps(gatesCommands) {
  return [
    { name: 'triage', agent: 'triage', needs_info: true },
    { name: 'research', agent: 'research' },
    { name: 'implement', agent: 'implement' },
    { name: 'review', agent: 'review', on_fail: 'implement', read_only: true, scope: 'research' },
    ...(gatesCommands.length
      ? [{ name: 'gates', command: gatesCommands, on_fail: 'implement' }]
      : []),
    { name: 'ship', agent: 'ship', pr: true },
  ];
}

export function factoryYaml(repo, harness, setupCommands, gatesCommands, harnessCommand = null) {
  return stringify({
    repo,
    base: 'main',
    poll_seconds: 60,
    workdir: '.factory/work',
    harness,
    ...(harnessCommand ? { harness_command: harnessCommand } : {}),
    labels: DEFAULT_LABELS,
    pipeline: {
      max_iterations: 3,
      step_timeout_minutes: 30,
      ...(setupCommands.length ? { setup: setupCommands } : {}),
      steps: defaultSteps(gatesCommands),
    },
    pr: {
      template: '.factory/pr-template.md',
      draft: false,
      reviewers: 'none',
    },
  });
}

// Claude permissions: minimal allow (read, edit, read-only git and the gates) and an explicit deny.
// Read-only git lets review check the diff scope; commit, push and reset stay denied.
// An unattended run does not wait for approval thanks to `--permission-prompts none` (claude adapter).
export function claudeSettings(gatesCommands = []) {
  const allow = [
    'Read',
    'Glob',
    'Grep',
    'Edit',
    'Write',
    'Bash(git diff:*)',
    'Bash(git status:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
    ...gatesCommands.map((c) => `Bash(${c}:*)`),
  ];
  const deny = [
    'git push',
    'git commit',
    'git reset',
    'git checkout',
    'git clean',
    'gh',
    'rm -rf',
    'sudo',
    'curl',
    'wget',
  ].map((c) => `Bash(${c}:*)`);
  return `${JSON.stringify({ permissions: { allow, deny } }, null, 2)}\n`;
}

// Looks for a rule `* ... text=auto ... eol=lf` (the one init writes) among the useful lines.
export function hasEolRule(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .some((line) => {
      const [pattern, ...attributes] = line.split(/\s+/);
      return pattern === '*' && attributes.includes('text=auto') && attributes.includes('eol=lf');
    });
}

// Writes the file unless it already exists and there is no --force; if it exists and does not match, notes it in `differing`.
function writeManaged(
  cwd,
  filePath,
  content,
  force,
  differing,
  matches = (text) => text === content,
) {
  const abs = join(cwd, filePath);
  if (existsSync(abs) && !force) {
    if (!matches(readFileSync(abs, 'utf8'))) differing.push(filePath);
    return false;
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return true;
}

// Appends the missing lines to .gitignore. Idempotent.
function actualizarGitignore(cwd) {
  const file = join(cwd, '.gitignore');
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  let modified = false;
  for (const line of GITIGNORE_ADDITIONS) {
    if (text.split(/\r?\n/).includes(line)) continue;
    if (text.length && !text.endsWith('\n')) text += '\n';
    text += `${line}\n`;
    modified = true;
  }
  if (modified || !existsSync(file)) writeFileSync(file, text);
  return modified;
}

function splitCommands(text) {
  return text
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

function readStdin() {
  return new Promise((resolve) => {
    const lines = [];
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => lines.push(line.trim()));
    rl.on('close', () => resolve(lines));
  });
}

export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const BANDERAS_DE_CONFIG = ['harness', 'repo', 'setup', 'gates', 'command'];

// Repo already configured: factory.yaml belongs to the user, it is read and not rewritten.
function fromConfig(cwd, opts) {
  const flags = BANDERAS_DE_CONFIG.filter((b) => opts[b] !== undefined);
  if (flags.length) {
    throw new Error(
      `${CONFIG_FILE} already exists: ${flags.map((b) => `--${b}`).join(', ')} is only valid with --force, which overwrites it.`,
    );
  }
  const config = loadConfig(cwd);
  return {
    harness: config.harness,
    repo: config.repo,
    labels: config.labels,
    gatesCommands: config.pipeline.steps
      .filter((s) => s.type === 'command')
      .flatMap((s) => s.command),
    yaml: null,
  };
}

// Values that may come from a flag; whatever is missing is asked for via stdin.
async function fromAssistant(opts) {
  let harness = opts.harness;
  let repo = opts.repo;
  let setupTexto = opts.setup;
  let gatesTexto = opts.gates;
  let template = opts.command;

  const missingTemplate = () => (harness ?? '') === 'custom' && template === undefined;
  let respuestas = [];
  if (
    !harness ||
    !repo ||
    setupTexto === undefined ||
    gatesTexto === undefined ||
    missingTemplate()
  ) {
    respuestas = await readStdin();
  }
  let i = 0;
  const next = (porDefecto) => {
    const value = respuestas[i++];
    return value === undefined || value === '' ? porDefecto : value;
  };

  if (!harness) harness = next(HARNESS_POR_DEFECTO);
  if (!HARNESSES.includes(harness)) {
    throw new Error(`Unknown harness: ${harness}. Must be one of: ${HARNESSES.join(', ')}.`);
  }
  if (!repo) repo = next('');
  if (!REPO_RE.test(repo)) {
    throw new Error(`Invalid repo: ${repo}. Must have the form owner/repo.`);
  }
  if (setupTexto === undefined) setupTexto = next('');
  if (gatesTexto === undefined) gatesTexto = next('');
  if (missingTemplate()) template = next('');

  if (harness === 'custom') {
    const problem = templateProblem(template);
    if (problem) throw new Error(problem);
  } else if (template !== undefined) {
    throw new Error('--command is only valid with --harness custom.');
  }

  const setupCommands = splitCommands(setupTexto);
  const gatesCommands = splitCommands(gatesTexto);
  return {
    harness,
    repo,
    labels: DEFAULT_LABELS,
    gatesCommands,
    yaml: factoryYaml(
      repo,
      harness,
      setupCommands,
      gatesCommands,
      harness === 'custom' ? template : null,
    ),
  };
}

export async function init(cwd, opts = {}) {
  const { force = false } = opts;
  const configFile = join(cwd, CONFIG_FILE);
  const { harness, repo, labels, gatesCommands, yaml } =
    existsSync(configFile) && !force ? fromConfig(cwd, opts) : await fromAssistant(opts);

  const adapter = resolver(harness);
  // factory only loads the agents from the harness folder: another folder would go unused.
  // A harness without an agents folder (custom) has its agents managed by its command template.
  const agentsDestination = agentDir(harness);
  if (opts.agentsDir && posix.normalize(opts.agentsDir) !== agentsDestination) {
    throw new Error(
      agentsDestination
        ? `--agents only accepts ${agentsDestination}: factory loads the agents from that folder.`
        : `--agents does not apply to harness ${harness}: its agents are managed by its command template.`,
    );
  }
  if (opts.skillsDir && !adapter.dirs.skills) {
    throw new Error(`--skills does not apply to harness ${harness}: it has no skills.`);
  }
  const skipped = [];
  const differing = [];

  if (opts.skillsDir && !existsSync(resolve(cwd, opts.skillsDir))) {
    throw new Error(`The skills folder does not exist: ${opts.skillsDir}`);
  }

  // 1. factory.yaml: only if it did not exist or --force is given.
  if (yaml) writeFileSync(configFile, yaml);

  // 2. Default agents in the harness folder (without --force they are not overwritten).
  const created = [];
  if (agentsDestination) {
    for (const fileName of readdirSync(AGENT_TEMPLATES).filter((f) => f.endsWith('.md'))) {
      const filePath = posix.join(agentsDestination, fileName);
      const content = readFileSync(join(AGENT_TEMPLATES, fileName), 'utf8');
      if (writeManaged(cwd, filePath, content, force, differing)) created.push(filePath);
    }
  }

  // 3. Harness permissions (Claude only: .claude/settings.json).
  const settingsCreated =
    !!adapter.permissions &&
    writeManaged(cwd, adapter.permissions, claudeSettings(gatesCommands), force, differing);

  // 4. Default skills in the harness skills folder (without --force they are not overwritten).
  const skills = [];
  if (adapter.dirs?.skills) {
    for (const rel of archivosDe(SKILL_TEMPLATES)) {
      const filePath = posix.join(adapter.dirs.skills, rel);
      const content = readFileSync(join(SKILL_TEMPLATES, rel), 'utf8');
      if (writeManaged(cwd, filePath, content, force, differing)) skills.push(filePath);
    }
  }

  // 4b. Skills (optional): each entry of the given folder goes to the harness skills folder.
  if (opts.skillsDir) {
    const source = resolve(cwd, opts.skillsDir);
    const destination = join(cwd, adapter.dirs.skills);
    mkdirSync(destination, { recursive: true });
    for (const entry of readdirSync(source)) {
      const filePath = posix.join(adapter.dirs.skills, entry);
      if (existsSync(join(cwd, filePath)) && !force) {
        skipped.push(filePath);
        continue;
      }
      cpSync(join(source, entry), join(cwd, filePath), { recursive: true, force: true });
      skills.push(filePath);
    }
  }

  // 5. PR template.
  const templateCreated = writeManaged(
    cwd,
    PR_TEMPLATE_DEST,
    readFileSync(PR_TEMPLATE, 'utf8'),
    force,
    differing,
  );

  // 6. .gitignore (idempotent).
  const gitignoreModified = actualizarGitignore(cwd);

  // 6b. .gitattributes: an existing one only differs if it lacks the line-ending rule.
  const gitattributesCreated = writeManaged(
    cwd,
    GITATTRIBUTES_DEST,
    GITATTRIBUTES_CONTENT,
    force,
    differing,
    hasEolRule,
  );

  // 7. Labels missing on GitHub. If they cannot be created, a warning is given without undoing what was written.
  let labelsCreated = [];
  let labelsError = null;
  try {
    labelsCreated = ensureLabels({ repo, labels })
      .filter((l) => l.missing)
      .map((l) => l.name);
  } catch (err) {
    labelsError = err.message;
  }

  return {
    repo,
    harness,
    sinVerificar: !adapter.verified,
    configFile: yaml ? CONFIG_FILE : null,
    created,
    skipped,
    differing,
    skills,
    settingsCreated,
    settingsPath: adapter.permissions,
    templateCreated,
    gitignoreModified,
    gitattributesCreated,
    labelsCreated,
    labelsError,
    agentsDir: agentsDestination,
  };
}
