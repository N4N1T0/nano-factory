import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { sandbox } from './helpers/sandbox.mjs';

const BASE = { config: null, issues: {} };

function lee(sb, filePath) {
  return readFileSync(join(sb.repo, filePath), 'utf8');
}

function agentTemplate(name) {
  return readFileSync(new URL(`../templates/agents/${name}.md`, import.meta.url), 'utf8');
}

function steps(cfg) {
  return cfg.pipeline.steps;
}

test('factory init with flags creates the full configuration', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test, npm run lint',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /factory init done/);

  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/widgets');
  assert.equal(cfg.harness, 'claude');
  assert.deepEqual(cfg.pipeline.setup, ['npm ci']);
  const gates = steps(cfg).find((s) => s.name === 'gates');
  assert.deepEqual(gates.command, ['npm test', 'npm run lint']);
  assert.equal(gates.on_fail, 'implement');
  const ship = steps(cfg).find((s) => s.name === 'ship');
  assert.equal(ship.pr, true);
  assert.equal(ship.agent, 'ship');

  assert.match(lee(sb, '.claude/agents/triage.md'), /name: triage/);
  assert.match(lee(sb, '.claude/agents/review.md'), /tools: Read, Glob, Grep/);

  const template = lee(sb, '.factory/pr-template.md');
  assert.match(template, /Closes #<N>/);

  const gitignore = lee(sb, '.gitignore');
  assert.match(gitignore, /\.factory\/\*/);
  assert.match(gitignore, /!\.factory\/pr-template\.md/);

  const labels = sb.ghState().labels.map((l) => l.name);
  assert.ok(labels.includes('factory-ready'));
  assert.ok(labels.includes('factory-in-progress'));
  assert.ok(labels.includes('factory-needs-info'));
  assert.ok(labels.includes('factory-review'));
  assert.ok(labels.includes('factory-failed'));
});

test('factory init interactive reads answers from stdin', (t) => {
  const sb = sandbox(t, BASE);
  const input = 'claude\nacme/widgets\nnpm ci\nnpm test, npm run lint\n';
  const r = sb.run(['init'], { input });
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/widgets');
  assert.equal(cfg.harness, 'claude');
  assert.deepEqual(cfg.pipeline.setup, ['npm ci']);
});

test('factory init --agents rejects a folder other than the harness folder', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test',
    '--agents',
    'agents/my-factory',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--agents only accepts \.claude\/agents/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('without setup or gates the generated factory.yaml is valid for factory', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.pipeline.setup, undefined);
  assert.ok(!cfg.pipeline.steps.some((s) => s.name === 'gates'));
  assert.equal(sb.run(['labels', '--dry-run']).code, 0);
});

test('in a configured repo, init without --force creates only what is missing', (t) => {
  const yaml = 'repo: acme/widgets\n# my configuration\n';
  const sb = sandbox(t, {
    config: yaml,
    issues: {},
    files: { '.claude/agents/triage.md': agentTemplate('triage') },
  });
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, 'factory.yaml'), yaml);
  assert.equal(lee(sb, '.claude/agents/triage.md'), agentTemplate('triage'));
  assert.equal(lee(sb, '.claude/agents/research.md'), agentTemplate('research'));
  assert.equal(lee(sb, '.gitattributes'), '* text=auto eol=lf\n');
  const commitear = r.stdout.split('factory init done')[1].split('Then')[0];
  assert.match(commitear, /- \.claude\/agents\/research\.md/);
  assert.match(commitear, /- \.gitattributes/);
  assert.doesNotMatch(commitear, /factory\.yaml|triage\.md/);
  assert.doesNotMatch(r.stdout, /differ from the template/);
  assert.ok(sb.ghState().labels.some((l) => l.name === 'factory-ready'));
});

test('in a configured repo, a modified agent is not touched and is listed as different', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'acme/widgets' },
    issues: {},
    files: { '.claude/agents/triage.md': 'MINE\n', '.gitattributes': '*.png binary\n' },
  });
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.claude/agents/triage.md'), 'MINE\n');
  assert.equal(lee(sb, '.gitattributes'), '*.png binary\n');
  const differing = r.stdout.match(/^They differ from the template.*$/m)?.[0] ?? '';
  assert.match(differing, /--force/);
  assert.match(differing, /\.claude\/agents\/triage\.md/);
  assert.match(differing, /\.gitattributes/);
  assert.doesNotMatch(differing, /research\.md|settings\.json|pr-template/);
});

test('in a configured repo, settings.json is compared with the gates in factory.yaml', (t) => {
  const sb = sandbox(t, {
    config: {
      repo: 'acme/widgets',
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'gates', command: ['npm test'], on_fail: 'implement' },
        ],
      },
    },
    issues: {},
  });
  assert.equal(sb.run(['init']).code, 0);
  const { permissions } = JSON.parse(lee(sb, '.claude/settings.json'));
  assert.ok(permissions.allow.includes('Bash(npm test:*)'));
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /differ from the template/);
});

test('in a configured repo, init without --force rejects the configuration flags', (t) => {
  const sb = sandbox(t, { config: { repo: 'acme/widgets' }, issues: {} });
  const r = sb.run(['init', '--repo', 'otro/repo']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /factory\.yaml already exists.*--force/);
  assert.deepEqual(sb.ghWrites(), []);
});

test('factory init --force overwrites the existing configuration', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'old/repo' },
    issues: {},
    files: { '.claude/agents/triage.md': 'MINE\n' },
  });
  const r = sb.run([
    'init',
    '--force',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/widgets');
  assert.equal(lee(sb, '.claude/agents/triage.md'), agentTemplate('triage'));
});

test('factory init rejects an invalid repo', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(['init', '--harness', 'claude', '--repo', 'no-valido']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Invalid repo/);
});

test('settings.json allows the gates and denies push, commit and gh', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    'npm ci',
    '--gates',
    'npm test',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const { permissions } = JSON.parse(lee(sb, '.claude/settings.json'));
  assert.ok(permissions.allow.includes('Bash(npm test:*)'));
  // Read-only git so that review can check the scope of the diff.
  for (const cmd of ['git diff', 'git status', 'git log', 'git show']) {
    assert.ok(permissions.allow.includes(`Bash(${cmd}:*)`), `missing ${cmd} in allow`);
  }
  // review may only use read-only git: no unrestricted Bash in its tools:.
  const reviewTools = lee(sb, '.claude/agents/review.md').match(/^tools: (.*)$/m)[1];
  assert.ok(reviewTools.includes('Bash(git diff:*)'));
  assert.ok(!/(^|,\s*)Bash\s*(,|$)/.test(reviewTools), 'review must not have unrestricted Bash');
  assert.ok(permissions.deny.includes('Bash(git commit:*)'));
  assert.ok(permissions.deny.includes('Bash(git push:*)'));
  assert.ok(permissions.deny.includes('Bash(gh:*)'));
});

test('factory init rejects an unknown harness', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'cursor',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Unknown harness: cursor/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('without --force it does not overwrite existing agents, template or settings', (t) => {
  const sb = sandbox(t, {
    config: null,
    issues: {},
    files: {
      '.claude/agents/triage.md': 'MINE\n',
      '.factory/pr-template.md': 'MY TEMPLATE\n',
    },
  });
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.claude/agents/triage.md'), 'MINE\n');
  assert.equal(lee(sb, '.factory/pr-template.md'), 'MY TEMPLATE\n');
  assert.match(r.stdout, /were not touched/);
  assert.match(r.stdout, /\.claude\/agents\/triage\.md/);
});

test('--skills DIR copies the skills to .claude/skills', (t) => {
  const sb = sandbox(t, {
    config: null,
    issues: {},
    files: { 'my-skills/demo/SKILL.md': 'skill demo\n' },
  });
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
    '--skills',
    'my-skills',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.claude/skills/demo/SKILL.md'), 'skill demo\n');
});

test('factory init copies the package skills by default, with their license notice', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  for (const skill of ['code-review', 'research', 'implement', 'tdd', 'pr']) {
    assert.match(lee(sb, `.claude/skills/${skill}/SKILL.md`), /^---\nname: /m);
  }
  assert.match(lee(sb, '.claude/skills/tdd/tests.md'), /\S/);
  assert.match(lee(sb, '.claude/skills/NOTICE.md'), /MIT License/);
});

test('the review agent uses the code-review skill and does not launch sub-agents', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run([
    'init',
    '--harness',
    'claude',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const review = lee(sb, '.claude/agents/review.md');
  assert.match(review, /the `code-review` skill/);
  assert.match(review, /You have no tool for launching agents/);
  assert.match(review, /origin\/<base>/);
});

const INIT_FLAGS = [
  'init',
  '--harness',
  'claude',
  '--repo',
  'acme/widgets',
  '--setup',
  '',
  '--gates',
  '',
];

test('factory init writes .gitattributes with LF line endings and lists it for commit', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(INIT_FLAGS);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.gitattributes'), '* text=auto eol=lf\n');
  assert.match(r.stdout, /- \.gitattributes/);
});

test('without --force it does not overwrite a different .gitattributes', (t) => {
  const sb = sandbox(t, { ...BASE, files: { '.gitattributes': '*.png binary\n' } });
  const r = sb.run(INIT_FLAGS);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lee(sb, '.gitattributes'), '*.png binary\n');
  assert.match(r.stdout, /were not touched.*\.gitattributes/);
});

test('with .gitattributes on the base, a clone with core.autocrlf=true keeps the files in LF', (t) => {
  // Regression of PR #2 of the test repo: on Windows, core.autocrlf=true wrote CRLF into the worktree.
  const sb = sandbox(t, BASE);
  assert.equal(sb.run(INIT_FLAGS).code, 0);
  sb.git('add', '-A');
  sb.git('commit', '-q', '-m', 'factory init');
  sb.git('push', '-q', 'origin', 'main');

  const clon = join(sb.dir, 'clon');
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=true', sb.origin, clon]);
  const eol = execFileSync('git', ['ls-files', '--eol', 'README.md'], {
    cwd: clon,
    encoding: 'utf8',
  });
  assert.match(eol, /i\/lf\s+w\/lf\s+attr\/text=auto eol=lf\s+README\.md/);
});

function linesIn(stdout, patterns) {
  let at = -1;
  for (const p of patterns) {
    const next = stdout.split('\n').findIndex((line, i) => i > at && p.test(line));
    assert.ok(next > at, `missing or out of order: ${p}\n${stdout}`);
    at = next;
  }
}

test('interactive init says what each question is for and reports each step in order', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(['init'], { input: 'claude\nacme/widgets\nnpm ci\nnpm test\n' });
  assert.equal(r.code, 0, r.stderr);
  linesIn(r.stdout, [
    /^The harness is the agent CLI/,
    /^Harness \[claude\]: $/,
    /^The repo is the GitHub repository/,
    /^Repo \(owner\/repo\): $/,
    /^Setup commands run in each new worktree/,
    /^Gate commands must pass/,
    /^init: writing factory\.yaml\.\.\.$/,
    /^init: factory\.yaml: written$/,
    /^init: copying agents \(5\) to \.claude\/agents\.\.\.$/,
    /^init: agents: 5 created, 0 already present$/,
    /^init: writing \.claude\/settings\.json\.\.\.$/,
    /^init: \.claude\/settings\.json: created$/,
    /^init: copying skills \(\d+ files\) to \.claude\/skills\.\.\.$/,
    /^init: skills: \d+ created, 0 already present$/,
    /^init: writing \.factory\/pr-template\.md, \.gitignore and \.gitattributes\.\.\.$/,
    /^init: files: .*pr-template\.md created, \.gitignore updated, \.gitattributes created$/,
    /^init: creating labels \(5\) on acme\/widgets\.\.\.$/,
    /^init: {3}listing labels of acme\/widgets\.\.\.$/,
    /^init: {3}listing labels of acme\/widgets: done in \d+\.\ds$/,
    /^init: {3}creating label factory-ready\.\.\.$/,
    /^init: {3}creating label factory-ready: done in \d+\.\ds$/,
    /^init: labels: 5 created, 0 already present$/,
    /^factory init done\. Files to commit:$/,
  ]);
  assert.match(r.stdout.trimEnd().split('\n').at(-1), /factory start/);
});

test('in a configured repo, the progress lines say what was already present', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'acme/widgets' },
    issues: {},
    files: { '.claude/agents/triage.md': agentTemplate('triage') },
  });
  assert.equal(sb.run(['labels']).code, 0);
  const r = sb.run(['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /The harness is/);
  linesIn(r.stdout, [
    /^init: factory\.yaml: already present, not rewritten$/,
    /^init: agents: 4 created, 1 already present$/,
    /^init: labels: 0 created, 5 already present$/,
  ]);
  assert.doesNotMatch(r.stdout, /creating label /);
});

// Repo detection (#120).

const NO_GH_VIEW = { 'repo view': 'no git remotes found' };

test('factory init proposes the repo from gh repo view and Enter accepts it', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'acme/detected' });
  const r = sb.run(['init'], { input: '\n\n\n\n' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Repo \[acme\/detected\]/);
  assert.match(r.stdout, /init: repo <- gh repo view: acme\/detected/);
  assert.equal(parse(lee(sb, 'factory.yaml')).repo, 'acme/detected');
});

for (const [name, url] of [
  ['HTTPS', 'https://github.com/acme/remote.git'],
  ['SSH scp-style', 'git@github.com:acme/remote.git'],
  ['SSH url', 'ssh://git@github.com/acme/remote'],
]) {
  test(`factory init falls back to the origin remote (${name})`, (t) => {
    const sb = sandbox(t, { ...BASE, failOnce: NO_GH_VIEW });
    sb.git('remote', 'set-url', 'origin', url);
    const r = sb.run(['init'], { input: '\n\n\n\n' });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Repo \[acme\/remote\]/);
    assert.match(r.stdout, /init: repo <- git remote get-url origin: acme\/remote/);
    assert.equal(parse(lee(sb, 'factory.yaml')).repo, 'acme/remote');
  });
}

test('factory init asks for the repo as before when the remote is not on GitHub', (t) => {
  const sb = sandbox(t, { ...BASE, failOnce: NO_GH_VIEW });
  sb.git('remote', 'set-url', 'origin', 'https://gitlab.com/acme/remote.git');
  const r = sb.run(['init'], { input: '\nacme/typed\n\n\n' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Repo \(owner\/repo\)/);
  assert.doesNotMatch(r.stdout, /init: repo <-/);
  assert.equal(parse(lee(sb, 'factory.yaml')).repo, 'acme/typed');
});

test('factory init asks for the repo as before when there is no remote', (t) => {
  const sb = sandbox(t, { ...BASE, failOnce: NO_GH_VIEW });
  sb.git('remote', 'remove', 'origin');
  const r = sb.run(['init'], { input: '\nacme/typed\n\n\n' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Repo \(owner\/repo\)/);
  assert.equal(parse(lee(sb, 'factory.yaml')).repo, 'acme/typed');
});

test('factory init --repo wins over the detected repo', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'acme/detected' });
  const r = sb.run(['init', '--repo', 'acme/flag'], { input: '\n\n\n' });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /init: repo <-/);
  assert.equal(parse(lee(sb, 'factory.yaml')).repo, 'acme/flag');
});

test('factory init --yes accepts the detected values and asks nothing', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'acme/detected' });
  const r = sb.run(['init', '--yes']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /init: repo <- gh repo view: acme\/detected/);
  assert.doesNotMatch(r.stdout, /Harness \[/);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/detected');
  assert.equal(cfg.harness, 'claude');
  assert.equal(cfg.pipeline.setup, undefined);
  assert.equal(
    steps(cfg).find((s) => s.name === 'gates'),
    undefined,
  );
});

test('factory init -y is the short form and still honours explicit flags', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'acme/detected' });
  const r = sb.run(['init', '-y', '--setup', 'npm ci', '--gates', 'npm test']);
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.repo, 'acme/detected');
  assert.deepEqual(cfg.pipeline.setup, ['npm ci']);
  assert.deepEqual(steps(cfg).find((s) => s.name === 'gates').command, ['npm test']);
});

test('factory init --yes fails when no repo can be detected', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(['init', '--yes']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Cannot detect the repo: pass --repo owner\/repo/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('factory init --yes with --repo works without detection', (t) => {
  const sb = sandbox(t, BASE);
  const r = sb.run(['init', '--yes', '--repo', 'acme/flag']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(parse(lee(sb, 'factory.yaml')).repo, 'acme/flag');
});

test('factory init --yes in a configured repo behaves as without it', (t) => {
  const sb = sandbox(t, { config: { repo: 'acme/widgets' }, nameWithOwner: 'acme/detected' });
  const before = lee(sb, 'factory.yaml');
  const r = sb.run(['init', '--yes']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /factory\.yaml: already present, not rewritten/);
  assert.doesNotMatch(r.stdout, /init: repo <-/);
  assert.equal(lee(sb, 'factory.yaml'), before);
});

test('factory init rejects a detected repo that is not owner/repo', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'not a repo' });
  const r = sb.run(['init', '--yes']);
  assert.equal(r.code, 1);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('factory init --yes honours --harness custom with --command', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'acme/detected' });
  const r = sb.run([
    'init',
    '--yes',
    '--harness',
    'custom',
    '--command',
    'run {agent} {prompt_file}',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.harness, 'custom');
  assert.equal(cfg.harness_command, 'run {agent} {prompt_file}');
});

test('factory init --yes with --harness custom and no --command fails', (t) => {
  const sb = sandbox(t, { ...BASE, nameWithOwner: 'acme/detected' });
  const r = sb.run(['init', '--yes', '--harness', 'custom']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--command is required/);
});
