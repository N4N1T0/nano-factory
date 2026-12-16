// `factory init` wizard: leaves a repo ready for `factory start`.
// Asks for the harness, repo, setup commands, gates (all with a detected default) and, with `custom`, the command template
// (with --yes it asks nothing and accepts every detected value);
// writes factory.yaml, copies the default agents and skills, generates the Claude permissions,
// copies the PR template, updates .gitignore, writes .gitattributes and creates the missing labels.
// In an already configured repo it does not ask or rewrite factory.yaml: it only creates what is missing.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

import { CONFIG_FILE, DEFAULT_LABELS, HARNESSES, loadConfig, RETRO_DEFAULTS } from './config.js';
import { detectProject, detectRepo, REPO_RE } from './detect.js';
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
    retro: RETRO_DEFAULTS,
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

// Asks one question at a time on stdin: says what the answer is for, then shows the prompt.
function stdinQuestions() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(purpose, prompt) {
      console.log(purpose);
      process.stdout.write(`${prompt}: `);
      const { value, done } = await lines.next();
      if (!process.stdin.isTTY) process.stdout.write('\n');
      return done ? undefined : value.trim();
    },
    close: () => rl.close(),
  };
}

// Runs one slow call between a line that says it started and one with its elapsed time.
function timed(say, what, fn) {
  say(`init:   ${what}...`);
  const start = Date.now();
  const result = fn();
  say(`init:   ${what}: done in ${((Date.now() - start) / 1000).toFixed(1)}s`);
  return result;
}

function tally(created, total) {
  return `${created} created, ${total - created} already present`;
}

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
// Priority for each value: flag, then answer, then detection, then error (repo) or empty (setup, gates).
// With `yes` nothing is asked: every detected or default value is accepted.
async function fromAssistant(cwd, opts, say) {
  const yes = opts.yes === true;
  let harness = opts.harness;
  let repo = opts.repo;
  let setupTexto = opts.setup;
  let gatesTexto = opts.gates;
  let template = opts.command;

  const missingTemplate = () => (harness ?? '') === 'custom' && template === undefined;
  const questions =
    !yes &&
    (!harness || !repo || setupTexto === undefined || gatesTexto === undefined || missingTemplate())
      ? stdinQuestions()
      : null;
  const next = async (purpose, prompt, porDefecto) => {
    const value = await questions.ask(purpose, prompt);
    return value === undefined || value === '' ? porDefecto : value;
  };

  try {
    if (!harness) {
      harness = yes
        ? HARNESS_POR_DEFECTO
        : await next(
            `The harness is the agent CLI that runs each step (${HARNESSES.join(', ')}).`,
            `Harness [${HARNESS_POR_DEFECTO}]`,
            HARNESS_POR_DEFECTO,
          );
    }
    if (!HARNESSES.includes(harness)) {
      throw new Error(`Unknown harness: ${harness}. Must be one of: ${HARNESSES.join(', ')}.`);
    }
    if (yes && missingTemplate()) {
      throw new Error('--command is required with --harness custom when --yes is given.');
    }
    if (!repo) {
      const detected = detectRepo(cwd);
      if (detected) say(`init: repo <- ${detected.source}: ${detected.value}`);
      if (yes) {
        if (!detected) {
          throw new Error('Cannot detect the repo: pass --repo owner/repo.');
        }
        repo = detected.value;
      } else {
        repo = await next(
          'The repo is the GitHub repository whose issues the factory processes.',
          detected ? `Repo [${detected.value}]` : 'Repo (owner/repo)',
          detected?.value ?? '',
        );
      }
    }
    if (!REPO_RE.test(repo)) {
      throw new Error(`Invalid repo: ${repo}. Must have the form owner/repo.`);
    }
    let detected = { setup: [], gates: [], sources: {} };
    if (setupTexto === undefined || gatesTexto === undefined) {
      detected = detectProject(cwd);
      if (setupTexto === undefined && detected.sources.setup) {
        say(`init: setup <- ${detected.sources.setup}: ${detected.setup.join(', ')}`);
      }
      if (gatesTexto === undefined) {
        if (detected.sources.gates) {
          say(`init: gates <- ${detected.sources.gates}`);
        } else if (detected.sources.packageJson) {
          say(
            'init: no gate scripts found in package.json (typecheck, lint, check, test): no gate proposed',
          );
        }
      }
    }
    if (setupTexto === undefined) {
      const found = detected.setup.join(', ');
      if (yes) {
        if (!found) say('init: warning: no setup commands detected; leaving setup empty');
        setupTexto = found;
      } else {
        setupTexto = await next(
          'Setup commands run in each new worktree before the first step, comma-separated (e.g. npm ci).',
          `Setup commands [${found || 'none'}]`,
          found,
        );
      }
    }
    if (gatesTexto === undefined) {
      const found = detected.gates.join(', ');
      if (yes) {
        if (!found) say('init: warning: no gate commands detected; leaving gates empty');
        gatesTexto = found;
      } else {
        gatesTexto = await next(
          'Gate commands must pass before the PR is opened, comma-separated (e.g. npm test, npm run lint).',
          `Gate commands [${found || 'none'}]`,
          found,
        );
      }
    }
    if (missingTemplate()) {
      template = await next(
        'The command template launches an agent through the shell, with {agent} and {prompt_file}.',
        'Command template',
        '',
      );
    }
  } finally {
    questions?.close();
  }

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
  const { force = false, say = console.log } = opts;
  const configFile = join(cwd, CONFIG_FILE);
  const { harness, repo, labels, gatesCommands, yaml } =
    existsSync(configFile) && !force ? fromConfig(cwd, opts) : await fromAssistant(cwd, opts, say);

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
  if (yaml) {
    say(`init: writing ${CONFIG_FILE}...`);
    writeFileSync(configFile, yaml);
    say(`init: ${CONFIG_FILE}: written`);
  } else {
    say(`init: ${CONFIG_FILE}: already present, not rewritten`);
  }

  // 2. Default agents in the harness folder (without --force they are not overwritten).
  const created = [];
  if (agentsDestination) {
    const agentFiles = readdirSync(AGENT_TEMPLATES).filter((f) => f.endsWith('.md'));
    say(`init: copying agents (${agentFiles.length}) to ${agentsDestination}...`);
    for (const fileName of agentFiles) {
      const filePath = posix.join(agentsDestination, fileName);
      const content = readFileSync(join(AGENT_TEMPLATES, fileName), 'utf8');
      if (writeManaged(cwd, filePath, content, force, differing)) created.push(filePath);
    }
    say(`init: agents: ${tally(created.length, agentFiles.length)}`);
  } else {
    say(`init: agents: skipped (harness ${harness} has no agents folder)`);
  }

  // 3. Harness permissions (Claude only: .claude/settings.json).
  let settingsCreated = false;
  if (adapter.permissions) {
    say(`init: writing ${adapter.permissions}...`);
    settingsCreated = writeManaged(
      cwd,
      adapter.permissions,
      claudeSettings(gatesCommands),
      force,
      differing,
    );
    say(`init: ${adapter.permissions}: ${settingsCreated ? 'created' : 'already present'}`);
  }

  // 4. Default skills in the harness skills folder (without --force they are not overwritten).
  const skills = [];
  if (adapter.dirs?.skills) {
    const skillFiles = archivosDe(SKILL_TEMPLATES);
    say(`init: copying skills (${skillFiles.length} files) to ${adapter.dirs.skills}...`);
    for (const rel of skillFiles) {
      const filePath = posix.join(adapter.dirs.skills, rel);
      const content = readFileSync(join(SKILL_TEMPLATES, rel), 'utf8');
      if (writeManaged(cwd, filePath, content, force, differing)) skills.push(filePath);
    }
    say(`init: skills: ${tally(skills.length, skillFiles.length)}`);
  } else {
    say(`init: skills: skipped (harness ${harness} has no skills)`);
  }

  // 4b. Skills (optional): each entry of the given folder goes to the harness skills folder.
  if (opts.skillsDir) {
    const source = resolve(cwd, opts.skillsDir);
    const destination = join(cwd, adapter.dirs.skills);
    mkdirSync(destination, { recursive: true });
    const entries = readdirSync(source);
    const before = skills.length;
    say(`init: copying ${opts.skillsDir} (${entries.length}) to ${adapter.dirs.skills}...`);
    for (const entry of entries) {
      const filePath = posix.join(adapter.dirs.skills, entry);
      if (existsSync(join(cwd, filePath)) && !force) {
        skipped.push(filePath);
        continue;
      }
      cpSync(join(source, entry), join(cwd, filePath), { recursive: true, force: true });
      skills.push(filePath);
    }
    say(`init: ${opts.skillsDir}: ${tally(skills.length - before, entries.length)}`);
  }

  say(`init: writing ${PR_TEMPLATE_DEST}, .gitignore and ${GITATTRIBUTES_DEST}...`);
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
  say(
    `init: files: ${PR_TEMPLATE_DEST} ${templateCreated ? 'created' : 'already present'}, .gitignore ${gitignoreModified ? 'updated' : 'already present'}, ${GITATTRIBUTES_DEST} ${gitattributesCreated ? 'created' : 'already present'}`,
  );

  // 7. Labels missing on GitHub. If they cannot be created, a warning is given without undoing what was written.
  let labelsCreated = [];
  let labelsError = null;
  say(`init: creating labels (${Object.keys(labels).length}) on ${repo}...`);
  try {
    const status = ensureLabels({ repo, labels }, { call: (what, fn) => timed(say, what, fn) });
    labelsCreated = status.filter((l) => l.missing).map((l) => l.name);
    say(`init: labels: ${tally(labelsCreated.length, status.length)}`);
  } catch (err) {
    labelsError = err.message;
    say('init: labels: failed');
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
