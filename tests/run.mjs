// `npm test`: creates the run's folder (with the sandbox template), runs the test files under
// `node --test` and deletes the folder.
// `--skip=a,b` leaves out `a.test.mjs` and `b.test.mjs`; other flags are passed on to `node --test`.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunRoot } from './helpers/sandbox.mjs';

const TESTS = dirname(fileURLToPath(import.meta.url));
const flags = process.argv.slice(2);
const skip = flags.find((f) => f.startsWith('--skip='));
const skipped = (skip?.slice('--skip='.length).split(',') ?? []).map((n) => `${n}.test.mjs`);

// Inside a git hook, GIT_DIR, GIT_INDEX_FILE and the like point at this repo: the sandboxes'
// `git` calls must not see them.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('GIT_')) delete process.env[name];
}

const root = createRunRoot();
try {
  const files = readdirSync(TESTS)
    .filter((f) => f.endsWith('.test.mjs') && !skipped.includes(f))
    .map((f) => join(TESTS, f));
  const r = spawnSync(process.execPath, ['--test', ...flags.filter((f) => f !== skip), ...files], {
    cwd: dirname(TESTS),
    env: { ...process.env, TEST_SANDBOX_ROOT: root },
    stdio: 'inherit',
  });
  process.exitCode = r.status ?? 1;
} finally {
  // The async rm, because on Node 20 rmSync does not retry EBUSY.
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
