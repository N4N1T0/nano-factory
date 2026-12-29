import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_FILES,
  BASE_CONFIG,
  BIN,
  GITATTRIBUTES,
  sandbox,
  TEMPLATE,
} from './helpers/sandbox.mjs';

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

// On Windows a signal sent with process.kill ends the process without running its handlers,
// so the daemon's graceful stop cannot be exercised from a test there.
const signals = { skip: process.platform === 'win32' && 'POSIX signals needed' };

const labels = (sb, n) =>
  sb
    .ghState()
    .issues[n].labels.map((l) => l.name)
    .sort();

async function until(condition, what) {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

// Runs the daemon in the foreground (as `factory run` does) so the test can signal it.
function runDaemon(sb) {
  const child = spawn(process.execPath, [BIN, 'run'], {
    cwd: sb.repo,
    env: sb.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => {
    output += c;
  });
  child.stderr.on('data', (c) => {
    output += c;
  });
  const exited = new Promise((ok) => child.once('exit', (code, signal) => ok({ code, signal })));
  return { child, exited, output: () => output };
}

function assertClean(sb, n = 7) {
  assert.deepEqual(labels(sb, n), ['factory-ready']);
  assert.ok(!existsSync(join(sb.repo, '.factory', 'work', `issue-${n}`)));
  assert.ok(!sb.git('worktree', 'list').includes(`issue-${n}`));
  assert.equal(sb.git('branch', '--list', `factory/issue-${n}`).trim(), '');
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(
    `${signal} during an agent step returns the issue to factory-ready and removes its worktree`,
    signals,
    async (t) => {
      const sb = sandbox(t, {
        issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
        files: FILES,
        config: {
          ...BASE_CONFIG,
          pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
        },
        claude: { triage: { hang: true } },
      });
      const d = runDaemon(sb);
      try {
        await until(() => sb.claudeCalls().length > 0, 'the agent to start');
        assert.deepEqual(labels(sb, 7), ['factory-in-progress']);

        d.child.kill(signal);
        const end = await d.exited;

        assert.equal(end.code, 0, d.output());
        assertClean(sb);
        assert.match(d.output(), /interrupted, back to ready/);
      } finally {
        d.child.kill('SIGKILL');
      }
    },
  );
}

test(
  'SIGINT during a command step kills the command and returns the issue to factory-ready',
  signals,
  async (t) => {
    const started = 'step-started';
    const sb = sandbox(t, {
      issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
      files: FILES,
      config: {
        ...BASE_CONFIG,
        pipeline: {
          steps: [
            {
              name: 'build',
              command: [
                `node -e "require('fs').writeFileSync('${started}','');setTimeout(()=>{},60000)"`,
              ],
            },
          ],
        },
      },
    });
    const d = runDaemon(sb);
    try {
      await until(
        () => existsSync(join(sb.repo, '.factory', 'work', 'issue-7', started)),
        'the command to start',
      );

      d.child.kill('SIGINT');
      const end = await d.exited;

      assert.equal(end.code, 0, d.output());
      assertClean(sb);
    } finally {
      d.child.kill('SIGKILL');
    }
  },
);

test(
  'SIGINT during the wait before a re-attempt returns the issue to factory-ready at once',
  signals,
  async (t) => {
    const sb = sandbox(t, {
      issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
      files: FILES,
      config: {
        ...BASE_CONFIG,
        pipeline: { steps: [{ name: 'review', agent: 'review', read_only: true }] },
      },
      claude: { review: { exit: 2 } },
    });
    sb.env.FACTORY_REATTEMPT_WAIT_MS = '600000';
    const d = runDaemon(sb);
    try {
      await until(() => d.output().includes('re-attempt 1/2'), 'the wait to start');

      d.child.kill('SIGINT');
      const end = await d.exited;

      assert.equal(end.code, 0, d.output());
      assertClean(sb);
    } finally {
      d.child.kill('SIGKILL');
    }
  },
);

// `factory cleanup` handles what a hard kill left behind.
function staleRun(sb, n = 7) {
  sb.git(
    'worktree',
    'add',
    '-q',
    `.factory/work/issue-${n}`,
    '-b',
    `factory/issue-${n}`,
    'origin/main',
  );
}

const STALE = {
  config: { repo: 'acme/widgets', cleanup: { enabled: false } },
  issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
};

test('cleanup --dry-run lists a stale factory-in-progress issue and its worktree, and touches nothing', (t) => {
  const sb = sandbox(t, STALE);
  staleRun(sb);

  const r = sb.run(['cleanup', '--dry-run']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7: stale factory-in-progress, would return it to factory-ready/);
  assert.match(r.stdout, /#7: would delete worktree/);
  assert.match(r.stdout, /#7: would delete local branch factory\/issue-7/);
  assert.match(r.stdout, /stale issues 1/);
  assert.deepEqual(sb.ghWrites(), []);
  assert.deepEqual(labels(sb, 7), ['factory-in-progress']);
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
});

test('cleanup returns a stale factory-in-progress issue to ready and deletes its worktree and branch', (t) => {
  const sb = sandbox(t, STALE);
  staleRun(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assertClean(sb);
});

test('cleanup leaves an issue whose run is alive alone', (t) => {
  const sb = sandbox(t, STALE);
  staleRun(sb);
  mkdirSync(join(sb.repo, '.factory', 'work', 'locks'), { recursive: true });
  writeFileSync(join(sb.repo, '.factory', 'work', 'locks', 'issue-7.lock'), String(process.pid));

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(labels(sb, 7), ['factory-in-progress']);
  assert.ok(existsSync(join(sb.repo, '.factory', 'work', 'issue-7')));
});

test('cleanup leaves a factory-in-progress issue with an open PR alone', (t) => {
  const sb = sandbox(t, {
    ...STALE,
    pulls: [
      {
        number: 3,
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
  });
  staleRun(sb);

  const r = sb.run(['cleanup']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /open PR/);
  assert.deepEqual(labels(sb, 7), ['factory-in-progress']);
});
