// `gh` calls that hit a rate limit wait and run again; other errors fail at once.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const ISSUES = { 7: { title: 'T', body: 'B' } };

// A command step that fails ends in `factory-failed` with one comment: several `gh` writes.
const FAILING = { ...BASE_CONFIG, pipeline: { steps: [{ name: 'build', command: ['exit 1'] }] } };

const SHIP = {
  ...BASE_CONFIG,
  pipeline: {
    steps: [
      { name: 'implement', agent: 'implement' },
      { name: 'ship', agent: 'ship', pr: true },
    ],
  },
  pr: { reviewers: ['@ann'] },
};

function setup(t, opts) {
  const sb = sandbox(t, { issues: ISSUES, files: CLEAN_FILES, config: FAILING, ...opts });
  sb.env.FACTORY_GH_RETRY_WAIT_MS = '0';
  return sb;
}

const calls = (sb, command) => sb.ghCalls().filter((c) => c.slice(0, 2).join(' ') === command);
const labels = (sb) => sb.ghState().issues[7].labels.map((l) => l.name);

test('a rate-limited gh call runs again and the execution goes on', (t) => {
  const sb = setup(t, { rateLimit: { 'issue view': 3, 'issue comment': 1 } });

  const r = sb.run(['7']);

  assert.equal(calls(sb, 'issue view').length, 4);
  assert.equal(calls(sb, 'issue comment').length, 2);
  assert.equal(sb.ghState().issues[7].comments.length, 1);
  assert.deepEqual(labels(sb), ['factory-failed']);
  assert.match(r.stderr, /gh issue comment: rate limited, retry 1\/3 in 0s/);
});

for (const stderr of [
  'gh: You have exceeded a secondary rate limit. Please wait a few minutes. (HTTP 403)',
  'GraphQL: was submitted too quickly (addComment)',
  'HTTP 429: Too Many Requests (https://api.github.com/graphql)',
  'GraphQL: API rate limit already exceeded for user ID 1.',
]) {
  test(`retries on: ${stderr}`, (t) => {
    const sb = setup(t, { failOnce: { 'issue comment': stderr } });

    sb.run(['7']);

    assert.equal(calls(sb, 'issue comment').length, 2);
    assert.equal(sb.ghState().issues[7].comments.length, 1);
  });
}

test('after 3 retries the rate-limit error fails the command', (t) => {
  const sb = setup(t, { rateLimit: { 'issue view': 9 } });

  const r = sb.run(['7']);

  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /rate limit exceeded/);
  assert.equal(calls(sb, 'issue view').length, 4);
  assert.deepEqual(sb.ghWrites(), []);
});

for (const stderr of [
  'HTTP 502: Bad Gateway (https://api.github.com/graphql)',
  'HTTP 503: Service Unavailable (https://api.github.com/graphql)',
]) {
  test(`does not retry on: ${stderr}`, (t) => {
    const sb = setup(t, { failOnce: { 'issue comment': stderr } });

    const r = sb.run(['7']);

    assert.notEqual(r.code, 0);
    assert.equal(calls(sb, 'issue comment').length, 1);
  });
}

function shipSetup(t, opts) {
  return setup(t, {
    config: SHIP,
    claude: {
      implement: { verdict: 'pass', edit: { 'feature.txt': 'x\n' } },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'Closes #7\n\n@ann' } },
    },
    ...opts,
  });
}

test('a rate-limited pr create runs again and opens one PR', (t) => {
  const sb = shipSetup(t, { rateLimit: { 'pr create': 1 } });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls(sb, 'pr create').length, 2);
  assert.equal(sb.ghState().pulls.length, 1);
  assert.deepEqual(labels(sb), ['factory-review']);
});

test('a rate limit after the PR was created adds the reviewers instead of creating it again', (t) => {
  const sb = shipSetup(t, { reviewersRateLimited: true });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls(sb, 'pr create').length, 1);
  assert.equal(sb.ghState().pulls.length, 1);
  const [edit] = calls(sb, 'pr edit');
  assert.ok(edit.includes('--add-reviewer') && edit.includes('@ann'));
  assert.deepEqual(labels(sb), ['factory-review']);
});
