// What the retro reads from GitHub, and the block while a retro PR is open.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BASE_CONFIG, BIN, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const FILES = { ...CLEAN_FILES, '.claude/agents/retro.md': 'retro agent\n' };

function setup(t, opts = {}) {
  return sandbox(t, {
    files: FILES,
    issues: { 7: { title: 'T', body: 'B' } },
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    ...opts,
  });
}

const pull = (number, ref, extra = {}) => ({
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  title: `PR ${number}`,
  state: 'open',
  head: { ref },
  ...extra,
});
const MERGED = { state: 'closed', merged_at: '2026-12-01T00:00:00Z' };

const retrosDir = (sb) => join(sb.repo, '.factory/work/retros');

// Runs an execution of #7 and then a retro; returns the context the retro agent got.
function contextOf(sb) {
  sb.run(['7']);
  const r = sb.run(['retro']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const [stamp] = readdirSync(retrosDir(sb));
  return readFileSync(join(retrosDir(sb), stamp, 'context.md'), 'utf8');
}

test('with a retro PR open, retro refuses, shows its URL and keeps the batch', (t) => {
  const sb = setup(t, { pulls: [pull(4, 'factory/retro-20261201-000000')] });
  sb.run(['7']);
  const claudeCalls = sb.claudeCalls().length;

  const r = sb.run(['retro']);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /a retro PR is open: https:\/\/github\.com\/acme\/widgets\/pull\/4/);
  assert.equal(existsSync(retrosDir(sb)), false);
  assert.equal(sb.claudeCalls().length, claudeCalls);
  assert.match(sb.run(['retro', '--dry-run']).stdout, /#7 /);
});

test('the context tells how the PRs of the batch issues ended', (t) => {
  const sb = setup(t, {
    pulls: [
      pull(2, 'factory/issue-7', {
        state: 'closed',
        comments: [{ author: { login: 'ana' }, body: 'Wrong approach.\n## Not a heading' }],
        reviews: [{ author: { login: 'bo' }, state: 'CHANGES_REQUESTED', body: 'Add a test.' }],
        review_comments: [
          { user: { login: 'bo' }, path: 'src/a.js', line: 3, body: 'Off by one.' },
        ],
        commits: [
          { oid: 'a'.repeat(40), messageHeadline: 'factory: T', authors: [{ login: 'tester' }] },
          { oid: 'b'.repeat(40), messageHeadline: 'fix the bound', authors: [{ login: 'ana' }] },
        ],
      }),
      pull(3, 'factory/issue-8'),
    ],
  });
  const context = contextOf(sb);
  for (const line of [
    /### Issue #7: https:\/\/github\.com\/acme\/widgets\/pull\/2 \(closed without merge\)/,
    /- ana:\n {4}> Wrong approach\.\n {4}> ## Not a heading/,
    /- bo \(CHANGES_REQUESTED\):\n {4}> Add a test\./,
    /- bo on src\/a\.js:3:\n {4}> Off by one\./,
    /- commits added by hand:\n {2}- bbbbbbb fix the bound \(ana\)/,
  ]) {
    assert.match(context, line);
  }
  assert.doesNotMatch(context, /factory: T|pull\/3/);
});

test('the context carries the last retro PR, merged or not', (t) => {
  const sb = setup(t, {
    pulls: [
      pull(1, 'factory/retro-20261101-000000', { ...MERGED, title: 'Older retro' }),
      pull(5, 'factory/retro-20261201-000000', {
        state: 'closed',
        title: 'Longer timeouts',
        body: 'Raise them.',
        comments: [{ author: { login: 'ana' }, body: 'No, too slow.' }],
      }),
    ],
  });
  const context = contextOf(sb);
  assert.match(
    context,
    /## Last retro pull request\n[\s\S]*pull\/5 \(closed without merge\)\n- title: Longer timeouts\n- body:\n {2}> Raise them\./,
  );
  assert.match(context, /- ana:\n {4}> No, too slow\./);
  assert.doesNotMatch(context, /Older retro/);
  assert.match(context, /### Issue #7: no pull request/);
});

test('a gh error while reading the input blocks the retro and keeps the batch', (t) => {
  const sb = setup(t, { pulls: [pull(2, 'factory/issue-7', MERGED)] });
  sb.run(['7']);
  const state = sb.ghState();
  state.failOnce = { 'api repos/acme/widgets/pulls/2/comments?per_page=100': 'boom' };
  writeFileSync(join(sb.dir, 'gh-state.json'), JSON.stringify(state));

  const r = sb.run(['retro']);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\[retro\] not started: could not read the pull requests: .*boom/);
  assert.equal(existsSync(retrosDir(sb)), false);
  assert.match(sb.run(['retro', '--dry-run']).stdout, /#7 /);
});

for (const [name, opts, message] of [
  [
    'a retro PR open',
    { pulls: [pull(4, 'factory/retro-20261201-000000')] },
    /a retro PR is open: \S+pull\/4/g,
  ],
  [
    '`gh pr list` failing once',
    { failOnce: { 'pr list': 'boom' } },
    /could not list the retro PRs/g,
  ],
]) {
  test(`the daemon with ${name} logs it once and keeps polling`, async (t) => {
    const sb = setup(t, {
      issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
      config: {
        ...BASE_CONFIG,
        poll_seconds: 1,
        pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
        retro: { enabled: true, every: 1 },
      },
      ...opts,
    });
    const child = spawn(process.execPath, [BIN, 'run'], { cwd: sb.repo, env: sb.env });
    const exited = new Promise((ok) => child.once('exit', ok));
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        output += chunk;
      });
    }
    const polls = () => sb.ghCalls().filter((a) => a[1] === 'list' && a.includes('factory-ready'));
    try {
      for (let i = 0; i < 600 && polls().length < 4; i++)
        await new Promise((ok) => setTimeout(ok, 100));
      assert.ok(polls().length >= 4, output);
      assert.equal(output.match(message)?.length, 1, output);
      assert.doesNotMatch(output, /poll failed/);
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
  });
}
