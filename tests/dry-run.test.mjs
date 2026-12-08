import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_FILES, BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const ISSUE = { 7: { title: 'Add export button', body: 'Export to CSV.' } };

test('dry-run shows the issue, the pipeline, the template, the mentions and the preflight without writing', (t) => {
  const sb = sandbox(t, { issues: ISSUE, files: CLEAN_FILES });

  const r = sb.run(['7', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Dry-run of issue #7: Add export button/);
  assert.match(r.stdout, /Branch: factory\/issue-7/);
  assert.match(r.stdout, /triage\s+agent triage/);
  assert.match(r.stdout, /review\s+agent review\s+\[on_fail → implement\]/);
  assert.match(r.stdout, /gates\s+command: npm test\s+\[on_fail → implement\]/);
  assert.match(r.stdout, /ship\s+agent ship\s+\[opens the PR\]/);
  assert.match(r.stdout, /\| ## What changes/);
  assert.match(r.stdout, /Mentions \(pr\.reviewers\):/);
  assert.match(r.stdout, /PR delivery \(context that ship will receive\):/);
  assert.match(r.stdout, /gh authenticated as tester/);
  assert.match(r.stdout, /Result: no failures/);
  assert.match(r.stdout, /nothing has been changed/);
  assert.deepEqual(sb.ghWrites(), []);
  assert.deepEqual(sb.claudeCalls(), []);
  assert.equal(sb.git('status', '--porcelain').trim(), '');
  assert.equal(sb.git('worktree', 'list').trim().split('\n').length, 1);
});

test('dry-run opens with the separator only when output.separator is on', (t) => {
  const off = sandbox(t, { issues: ISSUE, files: CLEAN_FILES });
  assert.doesNotMatch(off.run(['7', '--dry-run']).stdout, /── #7/);

  const on = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { ...BASE_CONFIG, output: { separator: true } },
  });
  const r = on.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^── #7 Add export button ─+\nDry-run of issue #7/);
});

test('dry-run shows setup, timeouts and custom steps', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        step_timeout_minutes: 20,
        setup: ['npm ci'],
        steps: [
          { name: 'implement', agent: 'implement' },
          {
            name: 'gates',
            command: ['npm test', 'npm run lint'],
            on_fail: 'implement',
            timeout_minutes: 5,
          },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
  });
  const r = sb.run(['7', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Setup: npm ci/);
  assert.match(r.stdout, /max_iterations: 2, default timeout: 20 min/);
  assert.match(
    r.stdout,
    /gates\s+command: npm test && npm run lint\s+\[on_fail → implement, timeout 5 min\]/,
  );
  assert.doesNotMatch(r.stdout, /triage/);
});

test('dry-run fails if the PR template is missing from the base branch', (t) => {
  const sb = sandbox(t, { issues: ISSUE, files: AGENT_FILES });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /PR template \.factory\/pr-template\.md is missing from the base branch/);
  assert.match(r.stdout, /PR template: \.factory\/pr-template\.md does not exist/);
});

test('dry-run fails with an issue that does not exist', (t) => {
  const sb = sandbox(t, { issues: ISSUE });
  const r = sb.run(['99', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Could not resolve to an issue/);
});

test('without factory.yaml it asks to run init', (t) => {
  const sb = sandbox(t, { config: null, issues: ISSUE });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /factory\.yaml does not exist.*factory init/);
  assert.deepEqual(sb.ghCalls(), []);
});

test('dry-run shows the explicit mentions with their origin', (t) => {
  const sb = sandbox(t, {
    issues: ISSUE,
    files: CLEAN_FILES,
    config: { ...BASE_CONFIG, pr: { reviewers: ['@claude', '@copilot'] } },
    users: ['tester', 'claude', 'copilot'],
    collaborators: ['tester', 'claude', 'copilot'],
  });
  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /@claude\s+← pr\.reviewers/);
  assert.match(r.stdout, /@copilot\s+← pr\.reviewers/);
  assert.match(r.stdout, /mentions: @claude, @copilot/);
});
