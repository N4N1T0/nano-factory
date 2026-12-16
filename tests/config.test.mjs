import assert from 'node:assert/strict';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';
import { test } from './helpers/shard.mjs';

const ISSUE = { 1: { title: 'x' } };

const steps = (...s) => ({ ...BASE_CONFIG, pipeline: { steps: s } });

const INVALID = [
  [
    'duplicate step names',
    steps({ name: 'a', agent: 'a' }, { name: 'a', agent: 'b' }),
    /step `a`: duplicate name/,
  ],
  [
    'on_fail pointing to a later step',
    steps({ name: 'a', agent: 'a', on_fail: 'b' }, { name: 'b', agent: 'b' }),
    /`on_fail` must point to an earlier step/,
  ],
  [
    'on_fail pointing to itself',
    steps({ name: 'a', agent: 'a', on_fail: 'a' }),
    /`on_fail` must point to an earlier step/,
  ],
  [
    'on_fail pointing to a step that does not exist',
    steps({ name: 'a', agent: 'a' }, { name: 'b', agent: 'b', on_fail: 'zz' }),
    /`zz` is not/,
  ],
  [
    'two steps with pr: true',
    steps({ name: 'a', agent: 'a', pr: true }, { name: 'b', agent: 'b', pr: true }),
    /only one step can have `pr: true`/,
  ],
  [
    'pr: true on a command step',
    steps({ name: 'a', command: ['x'], pr: true }),
    /`pr: true` is only valid in an `agent` step/,
  ],
  [
    'agent and command at the same time',
    steps({ name: 'a', agent: 'a', command: ['x'] }),
    /has both `agent` and `command`/,
  ],
  ['step without agent or command', steps({ name: 'a' }), /needs `agent` or `command`/],
  ['empty command', steps({ name: 'a', command: [] }), /`command` must be a list/],
  [
    'mention without @',
    { ...BASE_CONFIG, pr: { reviewers: ['claude'] } },
    /mentions not in @user format: "claude"/,
  ],
  [
    'invalid reviewers',
    { ...BASE_CONFIG, pr: { reviewers: 'everyone' } },
    /`pr.reviewers` must be `auto`, `none`/,
  ],
  [
    'agents block',
    { ...BASE_CONFIG, agents: { triage: { file: 'x' } } },
    /the `agents` block no longer exists/,
  ],
  ['concurrency', { ...BASE_CONFIG, concurrency: 2 }, /`concurrency` no longer exists/],
  [
    'unknown key in a step',
    steps({ name: 'a', agent: 'a', artifact: 'x' }),
    /unknown key `pipeline.steps\[0\].artifact`/,
  ],
  [
    'output.verbose: off is a string in YAML 1.2',
    { ...BASE_CONFIG, output: { verbose: 'off' } },
    /`output.verbose` must be true or false/,
  ],
  [
    'unknown key in output',
    { ...BASE_CONFIG, output: { colour: true } },
    /unknown key `output.colour`/,
  ],
  ['retro is not a map', { ...BASE_CONFIG, retro: true }, /`retro` must be a map/],
  ['unknown key in retro', { ...BASE_CONFIG, retro: { each: 3 } }, /unknown key `retro.each`/],
  [
    'retro.enabled is not a boolean',
    { ...BASE_CONFIG, retro: { enabled: 'yes' } },
    /`retro.enabled` must be true or false/,
  ],
  [
    'retro.every below 1',
    { ...BASE_CONFIG, retro: { every: 0 } },
    /`retro.every` must be a whole number > 0/,
  ],
  [
    'retro.every with decimals',
    { ...BASE_CONFIG, retro: { every: 1.5 } },
    /`retro.every` must be a whole number > 0/,
  ],
  [
    'retro.agent is empty',
    { ...BASE_CONFIG, retro: { agent: '' } },
    /`retro.agent` must be a non-empty string/,
  ],
  ['no repo', { base: 'main' }, /`repo` is required/],
  ['unknown harness', { ...BASE_CONFIG, harness: 'cursor' }, /`harness` must be one of/],
  [
    'setup is not a list',
    { ...BASE_CONFIG, pipeline: { setup: 'npm ci' } },
    /`pipeline.setup` must be a list/,
  ],
  [
    'negative timeout',
    steps({ name: 'a', agent: 'a', timeout_minutes: -1 }),
    /`timeout_minutes` must be a number greater than 0/,
  ],
  [
    'duplicate labels ignoring case',
    { ...BASE_CONFIG, labels: { review: 'Factory-Ready' } },
    /repeats the label of `labels.ready`/,
  ],
];

for (const [name, config, expected] of INVALID) {
  test(`invalid config: ${name}`, (t) => {
    const sb = sandbox(t, { config, issues: ISSUE });
    const r = sb.run(['1', '--dry-run']);
    assert.equal(r.code, 1, `should fail:\n${r.stdout}`);
    assert.match(r.stderr, /factory\.yaml is not valid/);
    assert.match(r.stderr, expected);
    assert.deepEqual(sb.ghCalls(), [], 'must not call gh with an invalid config');
  });
}

test('invalid config: lists all the problems at once', (t) => {
  const sb = sandbox(t, { config: { concurrency: 2, harness: 'x' }, issues: ISSUE });
  const r = sb.run(['1', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /`repo` is required/);
  assert.match(r.stderr, /`concurrency` no longer exists/);
  assert.match(r.stderr, /`harness` must be one of/);
});

test('invalid config: malformed YAML', (t) => {
  const sb = sandbox(t, { config: 'repo: [unclosed\n', issues: ISSUE });
  const r = sb.run(['1', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /invalid YAML/);
});

test('valid config: quoted mentions, auto and none', (t) => {
  for (const reviewers of [['@claude', '@copilot', '@renovate[bot]'], 'auto', 'none']) {
    const sb = sandbox(t, {
      config: { ...BASE_CONFIG, pr: { reviewers, draft: true } },
      issues: ISSUE,
      files: CLEAN_FILES,
    });
    const r = sb.run(['1', '--dry-run']);
    assert.equal(r.code, 0, r.stderr);
  }
});

test('invalid config: scope must point to an earlier step and read_only must be a boolean', (t) => {
  const sb = sandbox(t, {
    config: {
      repo: 'acme/widgets',
      pipeline: {
        steps: [
          { name: 'a', agent: 'a', scope: 'b' },
          { name: 'b', agent: 'b', read_only: 'yes' },
        ],
      },
    },
    issues: ISSUE,
  });
  const r = sb.run(['1', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /`scope` must point to an earlier step/);
  assert.match(r.stderr, /`read_only` must be true or false/);
});
