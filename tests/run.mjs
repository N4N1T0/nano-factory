// `npm test`: creates the run's folder (with the sandbox template), runs the test files under
// `node --test` and deletes the folder.
// Flags are passed on to `node --test`.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunRoot } from './helpers/sandbox.mjs';

const TESTS = dirname(fileURLToPath(import.meta.url));
const root = createRunRoot();
try {
  const files = readdirSync(TESTS)
    .filter((f) => f.endsWith('.test.mjs'))
    .map((f) => join(TESTS, f));
  const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], {
    cwd: dirname(TESTS),
    env: { ...process.env, TEST_SANDBOX_ROOT: root },
    stdio: 'inherit',
  });
  process.exitCode = r.status ?? 1;
} finally {
  // The async rm, because on Node 20 rmSync does not retry EBUSY.
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
