import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_FILES,
  BASE_CONFIG,
  esperarFin,
  GITATTRIBUTES,
  pidDelDaemon,
  sandbox,
  TEMPLATE,
} from './helpers/sandbox.mjs';

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

test('factory start with a failed preflight exits with 1 and creates no PID', (t) => {
  const sb = sandbox(t, {
    files: FILES,
    repo: { permissions: { push: false } },
  });

  const r = sb.run(['start']);

  assert.equal(r.code, 1, r.stderr);
  assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.pid')));
  assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.log')));
});

test('factory start with a correct preflight creates a PID and a log', async (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  try {
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(join(sb.repo, '.factory', 'factory.pid')));
    assert.ok(existsSync(join(sb.repo, '.factory', 'factory.log')));
    assert.ok(pid > 0, `invalid PID: ${pid}`);
  } finally {
    // Stopped even if an assertion fails, and nothing continues until the daemon has died.
    sb.run(['stop']);
    await esperarFin(pid);
  }
});

test('the daemon announces what it watches when it starts, even with no issues ready', async (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  const log = join(sb.repo, '.factory', 'factory.log');
  const expected = /Watching acme\/widgets for issues labelled factory-ready every 60s\./;
  try {
    assert.equal(r.code, 0, r.stderr);
    for (let i = 0; i < 100; i++) {
      if (expected.test(readFileSync(log, 'utf8'))) break;
      await new Promise((ok) => setTimeout(ok, 200));
    }
    assert.match(readFileSync(log, 'utf8'), expected);
  } finally {
    sb.run(['stop']);
    await esperarFin(pid);
  }
});

test('factory stop deletes the PID and stops the process', async (t) => {
  const sb = sandbox(t, {
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r1 = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  try {
    assert.equal(r1.code, 0, r1.stderr);
    assert.ok(existsSync(join(sb.repo, '.factory', 'factory.pid')));

    const r2 = sb.run(['stop']);
    assert.equal(r2.code, 0, r2.stderr);
    assert.ok(!existsSync(join(sb.repo, '.factory', 'factory.pid')));
  } finally {
    // If an assertion failed before `stop`, the daemon is still alive: stop it and wait.
    sb.run(['stop']);
    await esperarFin(pid);
  }
});

test('factory stop without a previous PID fails', (t) => {
  const sb = sandbox(t, { files: FILES });

  const r = sb.run(['stop']);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /No saved daemon PID/);
});

function comentarios(sb) {
  return (sb.ghState().issues[7].comments ?? []).map((c) => c.body);
}

test('the daemon rejects an issue with an open PR: factory-failed and a comment', async (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
    files: FILES,
    pulls: [
      {
        number: 3,
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] },
    },
  });

  const r = sb.run(['start']);
  const pid = pidDelDaemon(sb.repo);
  try {
    assert.equal(r.code, 0, r.stderr);
    for (let i = 0; i < 100; i++) {
      if (comentarios(sb).some((b) => /already has an open PR/.test(b))) break;
      await new Promise((ok) => setTimeout(ok, 200));
    }
    const issue = sb.ghState().issues[7];
    assert.deepEqual(
      issue.labels.map((l) => l.name),
      ['factory-failed'],
    );
    assert.ok(comentarios(sb).some((b) => /already has an open PR/.test(b)));
  } finally {
    sb.run(['stop']);
    await esperarFin(pid);
  }
});
