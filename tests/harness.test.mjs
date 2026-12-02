// Comprueba que los dobles del arnés se comportan como documenta tests/README.md.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isGhWrite, sandbox } from './helpers/sandbox.mjs';

test('el origin bare tiene la rama base con factory.yaml', (t) => {
  const sb = sandbox(t);
  const ls = sb.git('ls-tree', '--name-only', 'origin/main');
  assert.match(ls, /factory\.yaml/);
});

test('el claude falso sigue el guion y escribe el veredicto', (t) => {
  const sb = sandbox(t, {
    claude: { review: [{ verdict: 'fail' }, { verdict: 'pass', extra: { notes: 'ok' } }] },
  });
  const runDir = join(sb.dir, 'run');
  mkdirSync(runDir);
  const call = () =>
    spawnSync(process.execPath, [sb.env.FACTORY_CLAUDE_BIN, '-p', '--agent', 'review', 'prompt'], {
      cwd: sb.repo,
      env: { ...sb.env, FACTORY_RUN_DIR: runDir },
      encoding: 'utf8',
    });

  assert.equal(call().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(runDir, 'review.json'), 'utf8')), {
    verdict: 'fail',
  });
  assert.equal(call().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(runDir, 'review.json'), 'utf8')), {
    verdict: 'pass',
    notes: 'ok',
  });

  const calls = sb.claudeCalls();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].agent, 'review');
  assert.equal(calls[0].env.FACTORY_RUN_DIR, runDir);
});

test('el claude falso puede no escribir el JSON y editar el worktree', (t) => {
  const sb = sandbox(t, { claude: { implement: { missing: true, edit: { 'src/a.js': 'x' } } } });
  const runDir = join(sb.dir, 'run');
  mkdirSync(runDir);
  spawnSync(process.execPath, [sb.env.FACTORY_CLAUDE_BIN, '--agent', 'implement'], {
    cwd: sb.repo,
    env: { ...sb.env, FACTORY_RUN_DIR: runDir },
  });
  assert.equal(existsSync(join(runDir, 'implement.json')), false);
  assert.equal(readFileSync(join(sb.repo, 'src', 'a.js'), 'utf8'), 'x');
});

test('isGhWrite distingue lecturas de escrituras', () => {
  assert.equal(isGhWrite(['issue', 'view', '1']), false);
  assert.equal(isGhWrite(['api', 'user']), false);
  assert.equal(isGhWrite(['api', '-X', 'GET', 'repos/a/b']), false);
  assert.equal(isGhWrite(['issue', 'edit', '1', '--add-label', 'x']), true);
  assert.equal(isGhWrite(['label', 'create', 'x']), true);
  assert.equal(isGhWrite(['pr', 'create']), true);
  assert.equal(isGhWrite(['api', '-X', 'POST', 'repos/a/b/issues']), true);
  assert.equal(isGhWrite(['api', 'repos/a/b/labels', '-f', 'name=x']), true);
});
