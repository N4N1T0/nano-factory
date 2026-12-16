// What the retro reads from GitHub, and the block while a retro PR is open.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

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
