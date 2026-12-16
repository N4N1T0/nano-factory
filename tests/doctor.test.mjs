import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const ISSUE = { 7: { title: 'x' } };

test('preflight fails without push permission', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    repo: { permissions: { push: false } },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /no push permission to acme\/widgets/);
});

test('preflight fails if the base branch does not exist', (t) => {
  const sb = sandbox(t, { issues: ISSUE, files: CLEAN_FILES, branches: ['master'] });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /base branch main does not exist/);
});

test('preflight fails if .gitattributes is missing from the base branch', (t) => {
  const files = { ...CLEAN_FILES };
  delete files['.gitattributes'];
  const sb = sandbox(t, { issues: ISSUE, files });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /\.gitattributes is missing from the base branch/);
});

test('preflight fails if .gitattributes exists but does not set eol=lf or text=auto', (t) => {
  // A previous .gitattributes in the repo: init does not overwrite it without --force, so the rule does not apply.
  const files = { ...CLEAN_FILES, '.gitattributes': '*.png binary\n' };
  const sb = sandbox(t, { issues: ISSUE, files });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /\.gitattributes in the base branch does not set eol=lf and text=auto/);
  assert.match(r.stdout, /\* text=auto eol=lf/);
  assert.match(r.stdout, /at the top of the file/);
  assert.match(r.stdout, /commit \.gitattributes/);
});

test('preflight warns if labels are missing but does not fail', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    labels: [{ name: 'factory-ready', color: '0e8a16', description: 'x' }],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /missing labels: factory-in-progress/);
  assert.match(r.stdout, /Result: no failures, 1 warning/);
});

test('preflight requires the retro agent only with retro.enabled', (t) => {
  const run = (retro) =>
    sandbox(t, { config: { ...BASE_CONFIG, retro }, issues: ISSUE, files: CLEAN_FILES }).run([
      '7',
      '--dry-run',
    ]);
  const off = run({ enabled: false });
  assert.equal(off.code, 0, off.stdout);
  const on = run({ enabled: true });
  assert.equal(on.code, 1);
  assert.match(on.stdout, /missing agents in the base branch: \.claude\/agents\/retro\.md/);
});

test('preflight fails if an agent file is missing', (t) => {
  const files = { ...CLEAN_FILES };
  delete files['.claude/agents/ship.md'];
  const sb = sandbox(t, { issues: ISSUE, files });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /missing agents in the base branch: \.claude\/agents\/ship\.md/);
});

test('a mention that is not a user shows as a warning (possibly an app)', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { repo: 'acme/widgets', pr: { reviewers: ['@claude'] } },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@claude: not a user \(app or bot\?\)/);
});

test('a mention that is a user but not a collaborator warns', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { repo: 'acme/widgets', pr: { reviewers: ['@alice'] } },
    users: ['tester', 'alice'],
    collaborators: ['tester'],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@alice: not a collaborator of acme\/widgets/);
});

test('a mention that is a user and a collaborator is ok', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { repo: 'acme/widgets', pr: { reviewers: ['@alice'] } },
    users: ['tester', 'alice'],
    collaborators: ['tester', 'alice'],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@alice: user and collaborator/);
});

test('reviewers auto detects bots in .github/workflows', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: {
      ...CLEAN_FILES,
      '.github/workflows/ci.yml': 'on: [push]\n# reviewed by @github-actions[bot]\n',
    },
    config: { repo: 'acme/widgets', pr: { reviewers: 'auto' } },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@github-actions\[bot\]\s+← \.github\/workflows\/ci\.yml/);
});
