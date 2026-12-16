import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BASE_CONFIG, BIN, CLEAN_FILES, sandbox } from './helpers/sandbox.mjs';

const FILES = { ...CLEAN_FILES, '.claude/agents/retro.md': 'retro agent\n' };

// One agent step, no PR: an execution is cheap and ends as soon as triage answers.
function setup(t, { retro, ready = [], manual = [], claude = {} } = {}) {
  const issue = (n, labels) => [n, { title: `T${n}`, body: 'B', labels }];
  return sandbox(t, {
    files: FILES,
    issues: Object.fromEntries([
      ...ready.map((n) => issue(n, [{ name: 'factory-ready' }])),
      ...manual.map((n) => issue(n, [])),
    ]),
    config: {
      ...BASE_CONFIG,
      poll_seconds: 1,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
      retro,
    },
    claude,
  });
}

const agents = (sb) => sb.claudeCalls().map((c) => c.agent);

// What `factory retro --dry-run` would read.
function pending(sb) {
  const r = sb.run(['retro', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  return [...r.stdout.matchAll(/^ {2}#(\d+) /gm)].map((m) => Number(m[1]));
}

async function until(condition, what) {
  for (let i = 0; i < 600; i++) {
    if (condition()) return;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

// Runs the daemon in the foreground, so the test can watch and stop it.
function daemon(sb) {
  const child = spawn(process.execPath, [BIN, 'run'], {
    cwd: sb.repo,
    env: sb.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (c) => {
      output += c;
    });
  }
  const exited = new Promise((ok) => child.once('exit', (code) => ok(code)));
  const stop = async () => {
    child.kill('SIGKILL');
    await exited;
  };
  return { child, exited, stop, output: () => output };
}

const polls = (sb) =>
  sb.ghCalls().filter((a) => a[1] === 'list' && a.includes('factory-ready')).length;

test('the daemon runs a retro between issues once `every` executions are pending', (t) => {
  const sb = setup(t, { retro: { enabled: true, every: 2 }, ready: [7, 8, 9] });

  const r = sb.run(['run', '--limit', '3']);

  assert.equal(r.code, 0, r.stdout + r.stderr);
  // The retro does not count towards the limit: the third issue still runs.
  assert.deepEqual(agents(sb), ['triage', 'triage', 'retro', 'triage']);
  assert.deepEqual(pending(sb), [9]);
});

test('the daemon runs no retro with `retro.enabled: false`', (t) => {
  const sb = setup(t, { retro: { enabled: false, every: 1 }, ready: [7] });

  const r = sb.run(['run', '--limit', '1']);

  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(agents(sb), ['triage']);
});

test('`factory <n>` adds to the count without triggering a retro', (t) => {
  const sb = setup(t, { retro: { enabled: true, every: 2 }, manual: [7], ready: [8] });

  assert.equal(sb.run(['7']).code, 0);
  assert.equal(sb.run(['7', '--force']).code, 0);
  assert.deepEqual(agents(sb), ['triage', 'triage']);

  const r = sb.run(['run', '--limit', '1']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(agents(sb), ['triage', 'triage', 'triage', 'retro']);
});

test('a failed retro is logged and the daemon does not retry it', async (t) => {
  const sb = setup(t, {
    retro: { enabled: true, every: 1 },
    ready: [7],
    claude: { retro: { verdict: 'fail', extra: { reason: 'nothing readable' } } },
  });
  const d = daemon(sb);
  try {
    await until(() => polls(sb) >= 3, 'two polls after the retro');
    assert.match(d.output(), /\[retro\] failed: nothing readable/);
    assert.deepEqual(agents(sb), ['triage', 'retro']);
  } finally {
    await d.stop();
  }
});

test('while a retro runs, neither the daemon nor `factory retro` starts another', async (t) => {
  const sb = setup(t, { retro: { enabled: true, every: 1 }, ready: [7] });
  // The lock a retro of a live process (this one) holds.
  const locks = join(sb.repo, '.factory/work/locks');
  mkdirSync(locks, { recursive: true });
  writeFileSync(join(locks, 'retro.lock'), String(process.pid));

  const run = sb.run(['run', '--limit', '1']);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /\[retro\] skipped: a retro is already running/);

  const manual = sb.run(['retro']);
  assert.equal(manual.code, 1);
  assert.match(manual.stderr, /a retro is already running \(PID \d+\)/);

  assert.deepEqual(agents(sb), ['triage']);
  assert.deepEqual(pending(sb), [7]);
});

test('the daemon logs a retro already running once', async (t) => {
  const sb = setup(t, { retro: { enabled: true, every: 1 }, ready: [7] });
  const locks = join(sb.repo, '.factory/work/locks');
  mkdirSync(locks, { recursive: true });
  writeFileSync(join(locks, 'retro.lock'), String(process.pid));
  const d = daemon(sb);
  try {
    await until(() => polls(sb) >= 4, 'four polls');
    assert.equal(d.output().match(/a retro is already running/g)?.length, 1, d.output());
  } finally {
    await d.stop();
  }
});

// On Windows a signal sent with process.kill ends the process without running its handlers.
const signals = { skip: process.platform === 'win32' && 'POSIX signals needed' };

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} during a retro of the daemon does not consume its batch`, signals, async (t) => {
    const sb = setup(t, {
      retro: { enabled: true, every: 1 },
      ready: [7],
      claude: { retro: { hang: true } },
    });
    const d = daemon(sb);
    try {
      await until(() => agents(sb).includes('retro'), 'the retro to start');

      d.child.kill(signal);

      assert.equal(await d.exited, 0, d.output());
      assert.match(d.output(), /\[retro\] interrupted: the batch stays pending/);
      assert.doesNotMatch(d.output(), /poll failed/);
      assert.deepEqual(pending(sb), [7]);
      assert.equal(sb.git('branch', '--list', 'factory/retro-*'), '');
      const workdir = join(sb.repo, '.factory/work');
      assert.equal(existsSync(join(workdir, 'locks/retro.lock')), false);
      assert.deepEqual(
        readdirSync(workdir).filter((name) => name.startsWith('retro-')),
        [],
      );
    } finally {
      await d.stop();
    }
  });
}
