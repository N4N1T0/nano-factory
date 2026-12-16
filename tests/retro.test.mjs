import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const FILES = { ...CLEAN_FILES, '.claude/agents/retro.md': 'retro agent\n' };
const ISSUE = { title: 'T', body: 'B' };

// One agent step, no PR: an execution is cheap and its outcome is whatever triage says.
function setup(t, { retro, claude, config, issues = [7, 8, 9], ...opts } = {}) {
  return sandbox(t, {
    files: FILES,
    issues: Object.fromEntries(issues.map((n) => [n, { ...ISSUE }])),
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
      ...(retro ? { retro } : {}),
      ...config,
    },
    claude: claude ?? {},
    ...opts,
  });
}

const retrosDir = (sb) => join(sb.repo, '.factory/work/retros');

// The issues `factory retro --dry-run` would read, in order.
function listed(sb) {
  const r = sb.run(['retro', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  return [...r.stdout.matchAll(/^ {2}#(\d+) .*: (\w+)/gm)].map((m) => `${m[1]} ${m[2]}`);
}

test('retro with no finished execution says so and runs nothing', (t) => {
  const sb = setup(t);
  for (const args of [['retro'], ['retro', '--dry-run']]) {
    const r = sb.run(args);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /no pending executions/);
  }
  assert.equal(existsSync(retrosDir(sb)), false);
  assert.deepEqual(sb.claudeCalls(), []);
});

test('dry-run lists the finished executions with their outcome and creates nothing', (t) => {
  const sb = setup(t, {
    claude: {
      triage: [{ verdict: 'pass' }, { verdict: 'needs_info' }, { verdict: 'fail' }],
    },
  });
  sb.run(['7']);
  sb.run(['8']);
  sb.run(['9']);
  const calls = sb.ghCalls().length;

  assert.deepEqual(listed(sb), ['7 review', '8 needs_info', '9 failed']);
  assert.equal(existsSync(retrosDir(sb)), false);
  assert.equal(sb.claudeCalls().length, 3);
  assert.equal(sb.ghCalls().length, calls);
});

test('only the `every` most recent executions enter, and a --force is another one', (t) => {
  const sb = setup(t, { retro: { every: 2 } });
  sb.run(['7']);
  sb.run(['8']);
  sb.run(['7', '--force']);
  assert.deepEqual(listed(sb), ['8 review', '7 review']);
});

const PROPOSED = {
  'proposed/.claude/agents/triage.md': 'better triage\n',
  'proposed/.claude/skills/tdd/SKILL.md': 'a new skill\n',
  'proposed/.factory/pr-template.md': 'better template\n',
};
const PR = { title: 'Sharper triage', body: 'Triage failed on #7.' };
const proposing = (extra = {}) => ({ verdict: 'pass', extra: PR, output: PROPOSED, ...extra });

const retroStamps = (sb) => (existsSync(retrosDir(sb)) ? readdirSync(retrosDir(sb)) : []);
const retroBranches = (sb) =>
  sb.git('ls-remote', '--heads', 'origin', 'factory/retro-*').trim().split('\n').filter(Boolean);
const prCreates = (sb) => sb.ghCalls().filter((a) => a[0] === 'pr' && a[1] === 'create');
const flagOf = (args, name) => args[args.indexOf(name) + 1];

test('retro publishes the proposed files as a PR from the base branch', (t) => {
  const sb = setup(t, {
    config: { pr: { draft: true, reviewers: ['@copilot'] } },
    claude: { retro: proposing({ edit: { 'stray.txt': 'edited in place\n' } }) },
  });
  sb.run(['7']);

  const r = sb.run(['retro']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\[retro\] pass: PR https:\/\/github\.com\/acme\/widgets\/pull\/1/);

  const [stamp] = retroStamps(sb);
  const branch = `factory/retro-${stamp}`;
  assert.equal(retroBranches(sb).length, 1);
  sb.git('fetch', '-q', 'origin', branch);
  assert.deepEqual(sb.git('diff', '--name-only', 'main', 'FETCH_HEAD').trim().split('\n'), [
    '.claude/agents/triage.md',
    '.claude/skills/tdd/SKILL.md',
    '.factory/pr-template.md',
  ]);
  assert.equal(sb.git('show', 'FETCH_HEAD:.claude/agents/triage.md'), 'better triage\n');
  assert.match(sb.git('log', '-1', '--format=%s', 'FETCH_HEAD'), /^factory: Sharper triage/);

  const [create] = prCreates(sb);
  assert.equal(flagOf(create, '--title'), PR.title);
  assert.equal(flagOf(create, '--body'), PR.body);
  assert.equal(flagOf(create, '--base'), 'main');
  assert.equal(flagOf(create, '--head'), `acme:${branch}`);
  assert.equal(flagOf(create, '--reviewer'), '@copilot');
  assert.ok(create.includes('--draft'));
  assert.ok(!sb.ghCalls().some((a) => a[0] === 'label'));

  // The worktree is gone, the branch stays for the clean-up.
  assert.equal(existsSync(join(sb.repo, '.factory/work', `retro-${stamp}`)), false);
  assert.match(sb.git('branch', '--list', branch), /factory\/retro-/);

  const call = sb.claudeCalls().at(-1);
  assert.equal(call.agent, 'retro');
  assert.equal(call.env.FACTORY_RUN_DIR, join(retrosDir(sb), stamp));
  assert.equal(call.env.FACTORY_ISSUE, undefined);
  assert.deepEqual(listed(sb), []);
});

test('the context of the retro summarises each execution', (t) => {
  const sb = setup(t, {
    claude: {
      triage: {
        verdict: 'fail',
        extra: { reason: 'cannot reproduce' },
        result: {
          type: 'result',
          subtype: 'success',
          total_cost_usd: 0.5,
          permission_denials: [{}, {}],
        },
      },
    },
  });
  sb.run(['7']);
  const r = sb.run(['retro']);
  assert.equal(r.code, 0, r.stdout + r.stderr);

  const [stamp] = retroStamps(sb);
  const context = readFileSync(join(retrosDir(sb), stamp, 'context.md'), 'utf8');
  for (const line of [
    /### Issue #7: /,
    /- outcome: failed: cannot reproduce/,
    /- loop-backs: 0/,
    /- duration: \d+\.\ds/,
    /- cost \(estimate\): \$0\.5000/,
    /- permission denials: 2/,
    /- timeouts: none/,
    /- triage: fail: cannot reproduce/,
    /- artifacts: .*triage\.json/,
    /- streams: .*triage\.jsonl/,
  ]) {
    assert.match(context, line);
  }
});

for (const [name, retro] of [
  ['no proposed files', { verdict: 'pass' }],
  [
    'files equal to the base branch',
    { verdict: 'pass', extra: PR, output: { 'proposed/.claude/agents/ship.md': 'ship agent\n' } },
  ],
]) {
  test(`a pass with ${name} opens no PR and consumes the batch`, (t) => {
    const sb = setup(t, { claude: { retro } });
    sb.run(['7']);
    const r = sb.run(['retro']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /nothing to propose, no pull request/);
    assert.deepEqual(prCreates(sb), []);
    assert.deepEqual(retroBranches(sb), []);
    assert.equal(sb.git('branch', '--list', 'factory/retro-*'), '');
    assert.deepEqual(listed(sb), []);
  });
}

const rejectPushes = (sb) =>
  writeFileSync(join(sb.origin, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

for (const { name, retro, message, before, config, failOnce } of [
  {
    name: 'a path outside the allowed ones',
    retro: proposing({ output: { ...PROPOSED, 'proposed/factory.yaml': 'repo: a/b\n' } }),
    message: /proposed paths not allowed: factory\.yaml/,
  },
  {
    name: 'a fail verdict',
    retro: { verdict: 'fail', extra: { reason: 'nothing readable' } },
    message: /nothing readable/,
  },
  { name: 'no retro.json', retro: { missing: true }, message: /did not write "retro\.json"/ },
  {
    name: 'files without title and body',
    retro: { verdict: 'pass', output: PROPOSED },
    message: /no `title` or `body`/,
  },
  {
    name: 'a timeout',
    retro: { hang: true },
    config: {
      pipeline: {
        step_timeout_minutes: 0.05,
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    message: /timed out/,
  },
  { name: 'a rejected push', retro: proposing(), before: rejectPushes, message: /could not push/ },
  {
    name: 'gh pr create failing',
    retro: proposing(),
    failOnce: { 'pr create': 'boom' },
    message: /boom/,
  },
]) {
  test(`a retro with ${name} fails, is logged and consumes the batch`, (t) => {
    const sb = setup(t, { claude: { retro }, config, failOnce });
    sb.run(['7']);
    before?.(sb);

    const r = sb.run(['retro']);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /\[retro\] failed: /);
    assert.match(r.stdout, message);
    assert.equal((sb.ghState().pulls ?? []).length, 0);
    assert.equal(sb.git('branch', '--list', 'factory/retro-*'), '');
    assert.deepEqual(listed(sb), []);
  });
}

test('a retro that is killed does not consume the batch', (t) => {
  const sb = setup(t, { claude: { retro: { killFactory: true } } });
  sb.run(['7']);
  assert.notEqual(sb.run(['retro']).code, 0);
  assert.equal(retroStamps(sb).length, 1);
  assert.deepEqual(listed(sb), ['7 review']);
});

test('retro.json written inside the worktree is recovered', (t) => {
  const sb = setup(t, { claude: { retro: { verdict: 'pass', stray: [] } } });
  sb.run(['7']);
  const r = sb.run(['retro']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
});

test('factory usage shows the retro as step `retro`, with no issue', (t) => {
  const sb = setup(t, {
    config: { pipeline: { max_iterations: 0, steps: [{ name: 'triage', agent: 'triage' }] } },
  });
  sb.run(['7']);
  sb.run(['retro']);
  const r = sb.run(['usage', '--json']);
  assert.equal(r.code, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.byStep.find((s) => s.name === 'retro').attempts, 1);
  assert.deepEqual(summary.maxIterationsReached, [7]);
  assert.deepEqual(
    summary.logs.map((l) => l.issue),
    [7],
  );
});
