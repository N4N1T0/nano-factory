// What the code of an execution can reach: no `gh` tokens, and no git hooks in the factory's own
// commit and push.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BASE_CONFIG, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const TOKENS = {
  GH_TOKEN: 'secret-1',
  GITHUB_TOKEN: 'secret-2',
  GH_ENTERPRISE_TOKEN: 'secret-3',
  GITHUB_ENTERPRISE_TOKEN: 'secret-4',
};

// Writes, in the run directory, the token variables a shell command receives.
const PROBE = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const seen = Object.keys(process.env).filter((k) => /^(GH|GITHUB)_.*TOKEN$/i.test(k));
const file = join(process.env.FACTORY_RUN_DIR, 'env-' + process.argv[2] + '.json');
writeFileSync(file, JSON.stringify(seen));
`;

const ISSUES = { 7: { title: 'T', body: 'B' } };

function executionDir(sb) {
  const dir = join(sb.repo, '.factory/work/executions/7');
  return join(dir, readdirSync(dir)[0]);
}

const tokensOf = (env) => Object.keys(env).filter((k) => k in TOKENS);

test('setup, gates and agents run without gh tokens; the factory gh calls keep them', (t) => {
  const sb = sandbox(t, {
    issues: ISSUES,
    files: { ...CLEAN_FILES, 'probe.mjs': PROBE },
    config: {
      ...BASE_CONFIG,
      pipeline: {
        setup: ['node probe.mjs setup'],
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'gates', command: ['node probe.mjs gates'] },
        ],
      },
    },
  });
  Object.assign(sb.env, TOKENS);

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  for (const name of ['setup', 'gates']) {
    const seen = readFileSync(join(executionDir(sb), `env-${name}.json`), 'utf8');
    assert.deepEqual(JSON.parse(seen), [], name);
  }
  const [agent] = sb.claudeCalls();
  assert.deepEqual(tokensOf(agent.env), []);
  const { callTokens } = sb.ghState();
  assert.ok(callTokens.length > 0);
  for (const seen of callTokens) assert.deepEqual(seen.sort(), Object.keys(TOKENS).sort());
});

test('the retro agent runs without gh tokens', (t) => {
  const sb = sandbox(t, {
    issues: ISSUES,
    files: { ...CLEAN_FILES, '.claude/agents/retro.md': 'retro agent\n' },
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });
  assert.equal(sb.run(['7']).code, 0);
  Object.assign(sb.env, TOKENS);

  const r = sb.run(['retro']);

  assert.equal(r.code, 0, r.stderr);
  const [agent] = sb.claudeCalls();
  assert.equal(agent.agent, 'retro');
  assert.deepEqual(tokensOf(agent.env), []);
});

// Plants what an execution could leave behind: hook scripts, a `core.hooksPath` of its own and
// config-based hooks (git 2.54+; older versions ignore them). Each one
// records that it ran; the `pre-*` ones and `commit-msg` also refuse.
const PLANT = `
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const common = resolve(git('rev-parse', '--git-common-dir'));
const marker = resolve(common, 'hooks-ran').replaceAll('\\\\', '/');
const script = (name, code) =>
  '#!/bin/sh\\necho ' + name + ' >> "' + marker + '"\\nexit ' + code + '\\n';
// Only commit and push hooks: other git commands of the factory (\`worktree add\`, \`fetch\`) still
// run theirs, so hooks they share (\`post-index-change\`, \`reference-transaction\`) are left out.
const events = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-push'];
for (const dir of [resolve(common, 'hooks'), resolve(common, 'own-hooks')]) {
  mkdirSync(dir, { recursive: true });
  for (const name of events) {
    const file = resolve(dir, name);
    writeFileSync(file, script(name, name.startsWith('pre') || name === 'commit-msg' ? 1 : 0));
    chmodSync(file, 0o755);
  }
}
git('config', 'core.hooksPath', resolve(common, 'own-hooks'));
for (const event of ['pre-commit', 'pre-push']) {
  git('config', 'hook.planted=' + event + '.command', 'echo configured-' + event + ' >> "' + marker + '"; false');
  git('config', 'hook.planted=' + event + '.event', event);
}
`;

function hooksRun(sb) {
  try {
    return [...new Set(readFileSync(join(sb.repo, '.git', 'hooks-ran'), 'utf8').split(/\s+/))]
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

test('the factory commits and pushes without git hooks', (t) => {
  const sb = sandbox(t, {
    issues: ISSUES,
    files: { ...CLEAN_FILES, 'plant.mjs': PLANT },
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'gates', command: ['node plant.mjs'] },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
      pr: { reviewers: 'none' },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'fix.txt': 'fix\n' } },
      ship: { verdict: 'pass', extra: { title: 'Fix', body: 'Closes #7' } },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(sb.git('ls-remote', '--heads', 'origin'), /refs\/heads\/factory\/issue-7/);
  assert.equal(sb.ghState().pulls.length, 1);
  assert.deepEqual(hooksRun(sb), []);
});

test('the retro commits and pushes without git hooks', (t) => {
  const sb = sandbox(t, {
    issues: ISSUES,
    files: { ...CLEAN_FILES, '.claude/agents/retro.md': 'retro agent\n', 'plant.mjs': PLANT },
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['node plant.mjs'] }] },
    },
    claude: {
      retro: {
        verdict: 'pass',
        extra: { title: 'Sharper triage', body: 'Triage failed on #7.' },
        output: { 'proposed/dot-claude/agents/triage.md': 'better triage\n' },
      },
    },
  });
  assert.equal(sb.run(['7']).code, 0);
  rmSync(join(sb.repo, '.git', 'hooks-ran'), { force: true });

  const r = sb.run(['retro']);

  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(sb.git('ls-remote', '--heads', 'origin'), /refs\/heads\/factory\/retro-/);
  assert.deepEqual(hooksRun(sb), []);
});

test('cleanup deletes the remote branch without git hooks', (t) => {
  const sb = sandbox(t, {
    files: { ...CLEAN_FILES, 'plant.mjs': PLANT },
    config: { ...BASE_CONFIG, cleanup: { enabled: true, after_hours: 0 } },
    pulls: [
      {
        number: 7,
        state: 'closed',
        merged_at: '2020-01-01T00:00:00Z',
        head: { ref: 'factory/issue-7' },
      },
    ],
  });
  sb.git('push', '-q', 'origin', 'main:factory/issue-7');
  execFileSync(process.execPath, ['plant.mjs'], { cwd: sb.repo });

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(sb.git('ls-remote', '--heads', 'origin'), /factory\/issue-7/);
  assert.deepEqual(hooksRun(sb), []);
});
