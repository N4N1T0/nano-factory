import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { AGENT_FILES, BASE_CONFIG, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';
import { test } from './helpers/shard.mjs';

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

// Execution directory of an issue in the sandbox repo.
function executionsDir(sb, number) {
  return join(sb.repo, '.factory/work', 'executions', String(number));
}

// Names of the execution subdirectories (timestamps).
function execTimestamps(sb, number) {
  const d = executionsDir(sb, number);
  return existsSync(d) ? readdirSync(d) : [];
}

// Worktree directory of an issue.
function wtDir(sb, number) {
  return join(sb.repo, '.factory/work', `issue-${number}`);
}

// Last comment on the issue in the fake gh state.
function lastComment(sb, number) {
  const state = sb.ghState();
  const comments = state.issues?.[number]?.comments ?? [];
  return comments[comments.length - 1];
}

// Current labels of an issue in the fake gh state.
function issueLabels(sb, number) {
  return (sb.ghState().issues?.[number]?.labels ?? []).map((l) => l.name);
}

test('factory <n> without factory-ready accepts it and marks it in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Title', body: 'Body' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Factory for issue #7 completed/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const writes = sb.ghWrites();
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--add-label') && w.includes('factory-in-progress'),
    ),
  );
});

test('factory <n> with factory-ready removes it and adds in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-ready'));

  const writes = sb.ghWrites();
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--remove-label') && w.includes('factory-ready'),
    ),
  );
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--add-label') && w.includes('factory-in-progress'),
    ),
  );
});

test('each execution has its executions/<N>/<timestamp>/ directory with context.md', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        step_timeout_minutes: 5,
        setup: ['echo setup'],
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1, `expected at least one execution, got: ${JSON.stringify(stamps)}`);

  const execDir = join(executionsDir(sb, 7), stamps[0]);
  assert.ok(existsSync(join(execDir, 'context.md')));
  assert.match(readFileSync(join(execDir, 'context.md'), 'utf8'), /Context of step `build`/);
  assert.match(readFileSync(join(execDir, 'context.md'), 'utf8'), /# Context of step/);
});

test('a setup failure ends in factory-failed with a comment that includes the log', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        setup: ['exit 1'],
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr); // the CLI does not fail, the issue ends in failed

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment, 'expected a comment on the issue');
  assert.match(comment.body, /Factory failed/);

  // neither factory-in-progress nor factory-review is left
  assert.ok(!issueLabels(sb, 7).includes('factory-review'));
});

test('command steps write <step>.log only if they fail', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'build', command: ['echo ok'] },
          { name: 'test', command: ['exit 1'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);

  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);

  const files = readdirSync(execDir);
  assert.ok(!files.includes('build.log'), 'build must not have .log (it passed)');
  assert.ok(files.includes('test.log'), 'test must have .log (it failed)');
  assert.match(readFileSync(join(execDir, 'test.log'), 'utf8'), /exit 1/);
});

test('a step that fails without on_fail ends in factory-failed, with a comment, and the worktree is kept', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['exit 1'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Factory failed/);

  // the worktree is kept after the failure
  assert.ok(existsSync(wtDir(sb, 7)), 'the worktree must be kept after the failure');
});

test('without a PR step, success ends in factory-review and the worktree is deleted', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-failed'));

  // the worktree is deleted after success (without a PR step)
  assert.ok(!existsSync(wtDir(sb, 7)), 'the worktree must be deleted after success without a PR');
});

test('orphaned lock: a dead PID is detected and overwritten', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  // Write a lock with a PID that does not exist.
  const lockDir = join(sb.repo, '.factory/work', 'locks');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'issue-7.lock'), '999999');

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('an issue in factory-in-progress is rejected without --force', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /is already in `factory-in-progress`/);
  assert.match(r.stderr, /--force/);
});

test('with --force an issue in factory-in-progress is restarted', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  // First time with --force: it cleans up and runs.
  const r1 = sb.run(['7', '--force']);
  assert.equal(r1.code, 0, r1.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  // Second time with --force: the first execution's worktree no longer exists (it was deleted on success),
  // but --force must still work.
  const r2 = sb.run(['7', '--force']);
  assert.equal(r2.code, 0, r2.stderr);
});

test('with --force the labels from previous results (factory-failed) are removed', (t) => {
  const sb = sandbox(t, {
    issues: {
      7: {
        title: 'T',
        body: 'B',
        labels: [{ name: 'factory-in-progress' }, { name: 'factory-failed' }],
      },
    },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7', '--force']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('on_fail returns to the indicated step and exhausts max_iterations', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'ok', command: ['echo ok'] },
          { name: 'fail', command: ['exit 1'], on_fail: 'ok' },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Factory failed/);
});

test('factory <n> --dry-run keeps working without changes', (t) => {
  const sb = sandbox(t, { issues: { 7: { title: 'T', body: 'B' } }, files: FILES });

  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Dry-run of issue #7/);
  assert.deepEqual(sb.ghWrites(), []);
  assert.deepEqual(issueLabels(sb, 7), []);
});

test('an agent step with verdict pass moves on and ends in factory-review', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('an agent step with verdict fail ends in factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'fail' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('a triage step with needs_info leaves factory-needs-info and a comment', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'needs_info' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-needs-info']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /needs more information/);
});

test('an agent step without a .json counts as a failure', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { missing: true } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  // The reason lists what the run directory did hold, to tell where the agent wrote.
  assert.match(
    r.stdout,
    /did not write "triage\.json" \(run directory holds: context\.md, stream\/\)/,
  );
});

test('artifacts written inside the worktree are moved to the run directory', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass', stray: ['plan.md'] } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /warning: artifacts written inside the worktree, moved to the run directory: plan\.md, triage\.json/,
  );
  assert.match(r.stdout, /#7 \[triage\] pass/);
  const runs = join(sb.repo, '.factory/work/executions/7');
  const [run] = readdirSync(runs);
  assert.equal(readFileSync(join(runs, run, 'plan.md'), 'utf8'), 'stray plan.md\n');
});

test('an agent step that times out is killed and fails', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        step_timeout_minutes: 0.01,
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { hang: true } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('agent output is shown with the #N [step] prefix', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass', text: 'ready' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] {3}ready/);
});

test('A6: a 300 KB stream-json event arrives whole on a single line', (t) => {
  const text = `${'A'.repeat(300_000)}END`;
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass', text } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [triage]   '));
  assert.equal(lines.length, 1, 'expected a single line from the agent');
  assert.ok(lines[0].endsWith(`  ${text}`), 'the line must contain the full text');
});

test('A7/A9: only the assistant text is shown, once; unlisted events are hidden', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: {
      triage: {
        verdict: 'pass',
        text: 'Review ready',
        stream: [
          { type: 'hook_started', hook: 'SessionStart' },
          { type: 'thinking_tokens', tokens: 42 },
          { type: 'rate_limit_event', status: 'allowed' },
          { type: 'system', subtype: 'init', tools: ['Read', 'Edit'], commands: ['/help'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const agentLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [triage]   '));
  assert.deepEqual(agentLines, ['#7 [triage]   Review ready']);
  for (const ruido of ['hook_started', 'thinking_tokens', 'rate_limit_event', 'commands']) {
    assert.ok(!r.stdout.includes(ruido), `must not show ${ruido}`);
  }
});

test('A8: a result with a subtype other than success is shown with its subtype', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: {
      triage: {
        verdict: 'pass',
        stream: [
          {
            type: 'result',
            subtype: 'error_max_turns',
            is_error: true,
            result: 'the turns ran out',
          },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.ok(
    r.stdout.includes('#7 [triage]   → agent failure (error_max_turns): the turns ran out'),
    r.stdout,
  );
});

test('A2: each command step has a header and a summary with verdict and reason', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'build', command: ['echo ok'] },
          { name: 'test', command: ['exit 3'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('#7 ['));
  assert.deepEqual(lines, [
    '#7 [build] start',
    '#7 [build] pass',
    '#7 [test] start',
    '#7 [test] fail: "exit 3" exited with code 3',
  ]);
});

test('A3: the summary of an agent shows the reason from <step>.json or the reason for the failure', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement' },
        ],
      },
    },
    claude: {
      implement: [{ verdict: 'pass' }, { exit: 2 }],
      review: { verdict: 'fail', extra: { reason: 'the empty-case test is missing' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const summaries = r.stdout.split('\n').filter((l) => /^#7 \[\w+\] (pass|fail)/.test(l));
  assert.deepEqual(summaries, [
    '#7 [implement] pass',
    '#7 [review] fail: the empty-case test is missing',
    '#7 [implement] fail: the agent exited with code 2',
  ]);
});

test('A1: the log of a three-step run with noise is short and has no raw JSON', (t) => {
  const ruido = [
    { type: 'system', subtype: 'init', tools: Array(200).fill('Tool') },
    { type: 'hook_started', hook: 'SessionStart' },
    { type: 'thinking_tokens', tokens: 42 },
    { type: 'rate_limit_event', status: 'allowed' },
  ];
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'triage', agent: 'triage', needs_info: true },
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
        ],
      },
    },
    claude: {
      triage: { verdict: 'pass', stream: ruido, text: 'The issue is clear.' },
      implement: { verdict: 'pass', stream: ruido, text: 'Implemented and tested.' },
      review: { verdict: 'pass', stream: ruido, text: 'The diff meets the plan.' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.length <= 7000, `log of ${r.stdout.length} characters`);
  for (const crudo of ['"type"', 'hook_', 'rate_limit', 'thinking', '"subtype"']) {
    assert.ok(!r.stdout.includes(crudo), `must not show ${crudo}`);
  }
  const stepLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 ['));
  assert.deepEqual(stepLines, [
    '#7 [triage] start',
    '#7 [triage]   The issue is clear.',
    '#7 [triage] pass',
    '#7 [implement] start',
    '#7 [implement]   Implemented and tested.',
    '#7 [implement] pass',
    '#7 [review] start',
    '#7 [review]   The diff meets the plan.',
    '#7 [review] pass',
  ]);
});

test('output.verbose: false hides the agent text but keeps start, verdict and failures', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      output: { verbose: false },
      pipeline: {
        steps: [
          { name: 'triage', agent: 'triage' },
          { name: 'implement', agent: 'implement' },
        ],
      },
    },
    claude: {
      triage: { verdict: 'pass', text: 'The issue is clear.' },
      implement: {
        verdict: 'fail',
        text: 'Trying.',
        stream: [{ type: 'system', subtype: 'permission_denied', message: 'Bash(rm)' }],
        extra: { reason: 'blocked' },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const stepLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 ['));
  assert.deepEqual(stepLines, [
    '#7 [triage] start',
    '#7 [triage] pass',
    '#7 [implement] start',
    '#7 [implement]   [permission denied] Bash(rm)',
    '#7 [implement] fail: blocked',
  ]);
});

test('output.separator: true marks the start of each issue in the log', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Fix login', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      output: { separator: true },
      pipeline: { steps: [{ name: 'triage', agent: 'triage' }] },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n');
  const sep = lines.findIndex((l) => l.startsWith('── #7 Fix login ─'));
  assert.ok(sep !== -1, r.stdout);
  assert.ok(sep < lines.indexOf('#7 [triage] start'));
});

test('the reason from <step>.json reaches the comment on the failed issue', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'implement', agent: 'implement' }] },
    },
    claude: { implement: { verdict: 'fail', extra: { reason: 'module X does not compile' } } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(lastComment(sb, 7).body, /module X does not compile/);
});

test('if stream/ cannot be created, the agent step still runs without a dump', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          {
            name: 'blocks',
            command: [
              `node -e "require('fs').writeFileSync(require('path').join(process.env.FACTORY_RUN_DIR, 'stream'), 'x')"`,
            ],
          },
          { name: 'triage', agent: 'triage', needs_info: true },
        ],
      },
    },
    claude: { triage: { verdict: 'pass', text: 'hello' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] {3}hello/);
  assert.match(r.stdout, /#7 \[triage\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('the reason in the comment goes on one line and without control characters', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'implement', agent: 'implement' }] },
    },
    claude: {
      implement: {
        verdict: 'fail',
        extra: { reason: 'does not compile\u001b[2K\rpass\nsecond line' },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const body = lastComment(sb, 7).body;
  assert.match(body, /does not compile\[2Kpass/);
  assert.ok(!body.includes('\u001b'), 'no ANSI escapes');
  assert.ok(!body.includes('second line'), 'only the first line');
});

test('A4: the full agent stream is saved unchanged in stream/<step>.jsonl', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: {
      triage: {
        verdict: 'pass',
        text: 'hello',
        stream: [{ type: 'hook_started', hook: 'SessionStart' }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const execDir = join(executionsDir(sb, 7), execTimestamps(sb, 7)[0]);
  const lines = readFileSync(join(execDir, 'stream', 'triage.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean);
  assert.deepEqual(lines, [
    '{"type":"system","subtype":"init","agent":"triage"}',
    '{"type":"hook_started","hook":"SessionStart"}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}',
    '{"type":"result","subtype":"success","result":"fake triage: pass"}',
  ]);
});

test('A5: the stream of one step does not enter the context.md of the next', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'triage', agent: 'triage', needs_info: true },
          { name: 'implement', agent: 'implement' },
        ],
      },
    },
    claude: {
      triage: { verdict: 'pass', stream: [{ type: 'rate_limit_event', status: 'allowed' }] },
      implement: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  const execDir = join(executionsDir(sb, 7), execTimestamps(sb, 7)[0]);
  const context = readFileSync(join(execDir, 'context.md'), 'utf8');
  assert.match(context, /Context of step `implement`/);
  assert.match(context, /### triage\.json/);
  assert.ok(!context.includes('rate_limit_event'), 'the stream must not enter the context');
});

test('--permission-prompts none is passed to claude', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const calls = sb.claudeCalls();
  assert.ok(calls.length > 0, 'expected at least one call to claude');
  assert.ok(calls[0].args.includes('--permission-prompts'));
  assert.ok(calls[0].args.includes('none'));
});

test('the allow list of .claude/settings.json in the worktree is passed to claude with --allowedTools', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: {
      ...FILES,
      '.claude/settings.json': '{"permissions":{"allow":["Read","Edit","Bash(npm test:*)"]}}\n',
    },
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const args = sb.claudeCalls()[0].args;
  const i = args.indexOf('--allowedTools');
  assert.notEqual(i, -1, 'expected --allowedTools');
  assert.equal(args[i + 1], 'Read,Edit,Bash(npm test:*)');
});

test('the FACTORY_* variables are exported to the agent', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const calls = sb.claudeCalls();
  assert.ok(calls.length > 0, 'expected at least one call to claude');
  assert.equal(calls[0].env.FACTORY_ISSUE, '7');
  assert.ok(calls[0].env.FACTORY_RUN_DIR.includes(`executions${sep}7`));
  assert.equal(calls[0].env.FACTORY_BRANCH, 'factory/issue-7');
  assert.ok(calls[0].env.FACTORY_PROMPT_FILE.endsWith('context.md'));
});

test('context.md is written before each agent step with the issue data', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Issue title', body: 'Issue body' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);
  const context = readFileSync(join(execDir, 'context.md'), 'utf8');
  assert.match(context, /# Context of step `triage`/);
  assert.match(context, /Artifacts directory:/);
  assert.match(context, /Issue title/);
  assert.match(context, /Issue body/);
});

test('an agent step with on_fail goes back and exhausts max_iterations', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'ok', agent: 'ok' },
          { name: 'fail', agent: 'fail', on_fail: 'ok' },
        ],
      },
    },
    claude: {
      ok: { verdict: 'pass' },
      fail: { verdict: 'fail' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /loop-backs exhausted/);
});

const REVIEW_STEPS = [
  { name: 'implement', agent: 'implement' },
  { name: 'review', agent: 'review', read_only: true },
];

for (const [title, path, files, setup] of [
  ['a file that was already modified', 'file.txt', { ...FILES, 'file.txt': 'base\n' }],
  ['a file that was already untracked', 'new.txt', FILES],
  [
    'a tracked file that .gitignore matches',
    'kept.txt',
    { ...FILES, 'kept.txt': 'base\n' },
    ['echo kept.txt>> .gitignore'],
  ],
]) {
  test(`a read_only step that edits ${title} fails`, (t) => {
    const sb = sandbox(t, {
      issues: { 7: { title: 'T', body: 'B' } },
      files,
      config: { ...BASE_CONFIG, pipeline: { ...(setup && { setup }), steps: REVIEW_STEPS } },
      claude: {
        implement: { verdict: 'pass', edit: { [path]: 'implemented\n' } },
        review: { verdict: 'pass', edit: { [path]: 'rewritten by review\n' } },
      },
    });

    const r = sb.run(['7']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /#7 \[review\] fail: step "review" modified the worktree/);
    assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  });
}

test('a read_only step that leaves the worktree impossible to snapshot fails', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: REVIEW_STEPS } },
    claude: {
      review: {
        verdict: 'pass',
        edit: {
          'nested/.git/HEAD': 'ref: refs/heads/main\n',
          'nested/.git/objects/keep': '',
          'nested/.git/refs/keep': '',
        },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] fail: could not snapshot the worktree/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

// `git add` refuses a nested repo without commits: with no snapshot to compare, nothing is proven.
test('a read_only step fails the execution when the worktree cannot be snapshotted', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: { ...FILES, 'file.txt': 'base\n' },
    config: {
      ...BASE_CONFIG,
      pipeline: { setup: ['git init -q nested'], steps: REVIEW_STEPS },
    },
    claude: { review: { verdict: 'pass', edit: { 'file.txt': 'rewritten by review\n' } } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout + lastComment(sb, 7).body, /could not snapshot the worktree/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('a review that modifies the worktree fails even if its verdict is pass', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'pass', edit: { 'file.txt': 'content' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /modified the worktree/);
});

const SCOPE_STEPS = [
  { name: 'research', agent: 'research' },
  { name: 'implement', agent: 'implement' },
  { name: 'review', agent: 'review', read_only: true, scope: 'research', on_fail: 'implement' },
];

test('scope: a file outside research.json files makes review fail and goes back to implement', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { max_iterations: 1, steps: SCOPE_STEPS } },
    claude: {
      research: { verdict: 'pass', extra: { files: ['src/a.js'] } },
      implement: { verdict: 'pass', edit: { 'src/a.js': 'a\n', 'outside.txt': 'x\n' } },
      review: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const reviewLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [review] fail'));
  assert.equal(reviewLines.length, 2);
  assert.match(reviewLines[0], /files out of scope: outside\.txt$/);
  assert.equal(sb.claudeCalls().filter((c) => c.agent === 'implement').length, 2);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.match(lastComment(sb, 7).body, /files out of scope: outside\.txt/);
});

test('scope: a diff within the list passes, and what setup leaves does not count', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { setup: ['echo lock > setup.lock'], steps: SCOPE_STEPS },
    },
    claude: {
      research: { verdict: 'pass', extra: { files: ['src/a.js', 'tests/a.test.js'] } },
      implement: { verdict: 'pass', edit: { 'src/a.js': 'a\n', 'tests/a.test.js': 't\n' } },
      review: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('scope: without files in research.json, review passes with a warning', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: SCOPE_STEPS } },
    claude: {
      research: { verdict: 'pass' },
      implement: { verdict: 'pass', edit: { 'anything.txt': 'x\n' } },
      review: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] warning: research\.json has no "files"/);
  assert.match(r.stdout, /#7 \[review\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('exhausting max_iterations includes the last review.json in the comment', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement' },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'fail' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /loop-backs exhausted/);
  assert.match(comment.body, /"verdict":"fail"/);
});

test('convergence: review fails once, implement fixes it and the pipeline continues', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement' },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: [{ verdict: 'fail' }, { verdict: 'pass' }],
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('ship: commit, push, gh pr create, issue moves to factory-review and the worktree is deleted', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Title', body: 'Body' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'], draft: false },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'console.log("hello")\n' } },
      review: { verdict: 'pass' },
      ship: {
        verdict: 'pass',
        extra: {
          title: 'Add feature',
          body: '## What changes\n\n- feature\n\n## Why\n\nCloses #7\n\n@claude',
        },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-failed'));

  const writes = sb.ghWrites();
  assert.ok(
    writes.some((w) => w[0] === 'pr' && w[1] === 'create'),
    `expected gh pr create, got: ${JSON.stringify(writes)}`,
  );
  assert.ok(writes.some((w) => w.some((x) => x.includes('Add feature'))));
  assert.ok(writes.some((w) => w.some((x) => x.includes('Closes #7'))));
  assert.ok(writes.some((w) => w.some((x) => x.includes('@claude'))));
  assert.ok(writes.some((w) => w.some((x) => x === '--base') && w.includes('main')));
  const who = sb.git(
    '--git-dir',
    sb.origin,
    'log',
    '-1',
    '--format=%an <%ae>|%cn <%ce>',
    'factory/issue-7',
  );
  assert.equal(
    who.trim(),
    'Tess Ter <1+tester@users.noreply.github.com>|Tess Ter <1+tester@users.noreply.github.com>',
  );

  // worktree deleted, execution directory kept
  assert.ok(!existsSync(wtDir(sb, 7)), 'the worktree must be deleted after publishing the PR');
  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  assert.ok(existsSync(join(executionsDir(sb, 7), stamps[0], 'ship.json')));
});

test('the ship step receives the delivery block with the mentions in context.md', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Title', body: 'Body' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'], draft: false },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'console.log("hello")\n' } },
      review: { verdict: 'pass' },
      ship: {
        verdict: 'pass',
        extra: {
          title: 'Add feature',
          body: '## What changes\n\n- feature\n\n## Why\n\nCloses #7\n\n@claude',
        },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);
  const context = readFileSync(join(execDir, 'context.md'), 'utf8');

  assert.match(context, /## PR delivery/);
  assert.match(context, /- branch: factory\/issue-7/);
  assert.match(context, /- base: main/);
  assert.match(context, /- template: \.factory\/pr-template\.md/);
  assert.match(context, /- draft: false/);
  assert.match(context, /- mentions: @claude/);

  // The diff is written for the agent to read, new files included, and is not inlined.
  const diff = readFileSync(join(execDir, 'diff.patch'), 'utf8');
  assert.match(diff, /^\+console\.log\("hello"\)$/m);
  assert.match(context, /- diff: .*diff\.patch/);
  assert.doesNotMatch(context, /console\.log\("hello"\)/);
});

test('an empty diff fails the ship step without running its agent or opening a PR', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[ship\] fail: no diff available/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.match(lastComment(sb, 7).body, /no diff available/);
  assert.ok(!sb.claudeCalls().some((c) => c.agent === 'ship'), 'the ship agent must not run');
  assert.ok(!sb.ghWrites().some((w) => w[0] === 'pr'), 'no PR must be opened');
});

test('the no diff reason reaches the comment when the loop-backs of ship are exhausted', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'ship', agent: 'ship', pr: true, on_fail: 'implement' },
        ],
      },
    },
    claude: { implement: { verdict: 'pass' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.match(lastComment(sb, 7).body, /no diff available/);
});

test('ship.json without a title ends in factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /has no `title`/);
});

test('ship.json without a body ends in factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'Title' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /has no `body`/);
});

test('ship.json without Closes #N ends in factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'body without closing\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Closes #7/);
});

test('ship.json without the configured mention ends in factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'Closes #7\n' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /@claude/);
});

test('an open PR without --force is rejected with a comment and factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    pulls: [
      {
        number: 3,
        title: 'Existing',
        body: 'old',
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.ok(!issueLabels(sb, 7).includes('factory-review'));
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /already has an open PR/);
});

test('with --force and an open PR: push --force-with-lease and pr edit, without creating another', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    pulls: [
      {
        number: 3,
        title: 'Existing',
        body: 'old',
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'New title', body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7', '--force']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const writes = sb.ghWrites();
  assert.ok(
    writes.some((w) => w[0] === 'pr' && w[1] === 'edit' && w[2] === '3'),
    `expected gh pr edit 3, got: ${JSON.stringify(writes)}`,
  );
  // gh pr edit only accepts --add-reviewer (not --reviewer)
  const edit = writes.find((w) => w[0] === 'pr' && w[1] === 'edit');
  assert.ok(edit.includes('--add-reviewer') && !edit.includes('--reviewer'), edit.join(' '));
  assert.ok(!writes.some((w) => w[0] === 'pr' && w[1] === 'create'), 'must not create another PR');

  // the existing PR was updated
  const pulls = sb.ghState().pulls;
  const p = pulls.find((x) => x.number === 3);
  assert.ok(p);
  assert.equal(p.title, 'New title');
  assert.match(p.body, /Closes #7/);
});

test('read_only and needs_info work with any step name', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'questions', agent: 'triage', needs_info: true },
          { name: 'audit', agent: 'review', read_only: true },
        ],
      },
    },
    claude: { triage: { verdict: 'needs_info', artifact: 'questions' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-needs-info']);
});

test('without read_only, a step named review can modify the worktree', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'review', agent: 'review' }] },
    },
    claude: { review: { verdict: 'pass', edit: { 'file.txt': 'content' } } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('re-running an issue after a failed run replaces the leftover worktree without --force', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['exit 1'] }],
      },
    },
  });
  const first = sb.run(['7']);
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.ok(existsSync(wtDir(sb, 7)));

  const second = sb.run(['7']);
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.doesNotMatch(lastComment(sb, 7).body, /could not create the worktree/);
});

const EVIDENCE_STEPS = (extra = {}) => [
  { name: 'implement', agent: 'implement' },
  { name: 'review', agent: 'review', on_fail: 'implement', ...extra },
];

test('evidence: a pass with evidence prints it next to the verdict', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: EVIDENCE_STEPS() } },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'pass', extra: { evidence: ['read src/a.js', 'ran npm test'] } },
    },
  });
  const r = sb.run(['7']);
  assert.match(r.stdout, /#7 \[review\] pass \(evidence: read src\/a\.js; ran npm test\)/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('evidence: without require_evidence a pass with no evidence keeps the current behaviour', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: EVIDENCE_STEPS() } },
    claude: { implement: { verdict: 'pass' }, review: { verdict: 'pass' } },
  });
  const r = sb.run(['7']);
  assert.match(r.stdout, /#7 \[review\] pass$/m);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('evidence: require_evidence turns a pass without evidence into a fail that loops back and exhausts max_iterations', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { max_iterations: 1, steps: EVIDENCE_STEPS({ require_evidence: true }) },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'pass', extra: { evidence: [] } },
    },
  });
  const r = sb.run(['7']);
  const reviewLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [review] fail'));
  assert.equal(reviewLines.length, 2);
  assert.match(reviewLines[0], /missing evidence$/);
  assert.equal(sb.claudeCalls().filter((c) => c.agent === 'implement').length, 2);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('evidence: require_evidence lets a pass with evidence through', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: EVIDENCE_STEPS({ require_evidence: true }) } },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'pass', extra: { evidence: ['ran npm test'] } },
    },
  });
  const r = sb.run(['7']);
  assert.match(r.stdout, /#7 \[review\] pass \(evidence: ran npm test\)/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('evidence: require_evidence is rejected on a command step', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'gate', command: ['true'], require_evidence: true }] },
    },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr + r.stdout, /`require_evidence: true` is only valid in an `agent` step/);
});

// Durable per-issue log and end-of-issue summary.
function issueLog(sb, number) {
  const file = join(sb.repo, '.factory/logs', `issue-${number}.log`);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

const OK_PIPELINE = { steps: [{ name: 'build', command: ['echo ok'] }] };

test('a processed issue leaves .factory/logs/issue-N.log with the live lines and a summary', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: OK_PIPELINE },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const log = issueLog(sb, 7);
  assert.ok(log, 'expected .factory/logs/issue-7.log');
  assert.match(log, /^═══ run \d{4}-\d{2}-\d{2}T[\d:.]+Z ═══$/m);
  assert.match(log, /^#7 \[build\] start$/m);
  assert.match(log, /^#7 \[build\] pass$/m);
  assert.match(log, /^#7 summary: 1 steps, 0 loop-backs, \d+\.\ds, cost n\/a, no PR$/m);
  // the live output carries the same summary line
  assert.match(r.stdout, /^#7 summary: 1 steps, 0 loop-backs, \d+\.\ds, cost n\/a, no PR$/m);
});

test('a failed issue ends with a summary line carrying the reason', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['exit 3'] }] },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /^#7 summary: 1 steps, 0 loop-backs, .*, failed: "exit 3" exited with code 3$/m,
  );
  assert.match(issueLog(sb, 7), /^#7 summary: .*failed: /m);
});

test('a re-run of the same issue appends to its log with a run separator', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: OK_PIPELINE },
  });

  assert.equal(sb.run(['7']).code, 0);
  const first = issueLog(sb, 7);
  assert.equal(sb.run(['7']).code, 0);
  const second = issueLog(sb, 7);

  assert.ok(second.startsWith(first), 'the first run must stay at the start of the log');
  assert.equal(second.match(/^═══ run /gm).length, 2);
  assert.equal(second.match(/^#7 summary:/gm).length, 2);
});

test('a needs_info issue ends with a summary line saying so', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    claude: { triage: { verdict: 'needs_info', reason: 'which browser?' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^#7 summary: 1 steps, 0 loop-backs, .*, needs info: .+$/m);
  assert.match(issueLog(sb, 7), /^#7 summary: .*needs info/m);
});

test('output.separator also goes to the issue log', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Fix login', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, output: { separator: true }, pipeline: OK_PIPELINE },
  });

  assert.equal(sb.run(['7']).code, 0);
  assert.match(issueLog(sb, 7), /^\u2500\u2500 #7 Fix login \u2500/m);
});

// Re-attempts: a `read_only` step that breaks without a verdict runs again (issue #161).
const reattemptSandbox = (t, review, { maxIterations = 1, files = FILES, step = {} } = {}) =>
  sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: maxIterations,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement', ...step },
        ],
      },
    },
    claude: { review },
  });

const agentCalls = (sb) => sb.claudeCalls().map((c) => c.agent);

const usageRecords = (sb, step) =>
  execTimestamps(sb, 7)
    .flatMap((ts) =>
      readFileSync(join(executionsDir(sb, 7), ts, 'usage.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean),
    )
    .map((l) => JSON.parse(l))
    .filter((r) => r.step === step);

for (const [title, broken, reason] of [
  ['exits with an error', { exit: 2 }, 'the agent exited with code 2'],
  ['writes no verdict', { missing: true }, 'did not write "review.json"'],
  ['writes an unknown verdict', { verdict: 'ok' }, 'invalid verdict "ok"'],
]) {
  test(`a read_only step that ${title} is re-attempted, not looped back`, (t) => {
    const sb = reattemptSandbox(t, [broken, { verdict: 'pass' }]);

    const r = sb.run(['7']);
    assert.equal(r.code, 0, r.stderr);
    const line = r.stdout.split('\n').find((l) => l.startsWith('#7 [review] re-attempt'));
    assert.ok(line?.startsWith('#7 [review] re-attempt 1/2 in 0s: '), r.stdout);
    assert.ok(line.includes(reason), line);
    assert.deepEqual(agentCalls(sb), ['implement', 'review', 'review']);
    assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
    const records = usageRecords(sb, 'review');
    assert.deepEqual(
      records.map((u) => [u.verdict, u.iteration]),
      [
        ['fail', 0],
        ['pass', 0],
      ],
    );
  });
}

test('when the re-attempts run out the issue ends in factory-failed without following on_fail', (t) => {
  const sb = reattemptSandbox(t, { exit: 2 });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] re-attempt 2\/2 in 0s/);
  assert.deepEqual(agentCalls(sb), ['implement', 'review', 'review', 'review']);
  assert.equal(usageRecords(sb, 'review').length, 3);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.match(
    lastComment(sb, 7).body,
    /step "review" gave no verdict after 3 attempts: the agent exited with code 2/,
  );
});

test('re-attempts do not count towards max_iterations and are counted anew after a loop-back', (t) => {
  const broken = { exit: 2 };
  const sb = reattemptSandbox(t, [
    broken,
    broken,
    { verdict: 'fail' },
    broken,
    broken,
    { verdict: 'pass' },
  ]);

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(agentCalls(sb).filter((a) => a === 'implement').length, 2);
  assert.equal(agentCalls(sb).filter((a) => a === 'review').length, 6);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('a re-attempt does not read the verdict a broken attempt left behind', (t) => {
  const sb = reattemptSandbox(t, [{ verdict: 'pass', exit: 2 }, { missing: true }]);

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /#7 \[review\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('a re-attempt does not recover a verdict left inside the worktree by an earlier attempt', (t) => {
  const sb = reattemptSandbox(t, [{ verdict: 'pass', stray: [], exit: 2 }, { missing: true }], {
    files: { ...FILES, '.gitignore': '.factory/*\n!.factory/pr-template.md\n' },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /#7 \[review\] pass|artifacts written inside the worktree/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('a loop-back does not read the verdict of the previous attempt', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        steps: [
          { name: 'prepare', command: ['echo ok'] },
          { name: 'implement', agent: 'implement', on_fail: 'prepare' },
        ],
      },
    },
    claude: { implement: [{ verdict: 'fail' }, { missing: true }] },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[implement\] fail: step "implement" did not write "implement\.json"/);
});

test('a read_only step that edits the worktree and exits with an error is not re-attempted', (t) => {
  const sb = reattemptSandbox(t, { exit: 2, edit: { 'file.txt': 'x\n' } }, { maxIterations: 0 });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] fail: step "review" modified the worktree/);
  assert.deepEqual(agentCalls(sb), ['implement', 'review']);
});

test('a read_only step that times out is not re-attempted', (t) => {
  const sb = reattemptSandbox(t, { hang: true }, { step: { timeout_minutes: 0.01 } });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] fail: step "review" timed out/);
  assert.doesNotMatch(r.stdout, /re-attempt/);
});
