// `npm test`: builds the sandbox template once, then runs the test files under `node --test`.
// Flags are passed on to `node --test`.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTemplate } from './helpers/sandbox.mjs';

const TESTS = dirname(fileURLToPath(import.meta.url));
// A single parent folder for everything the tests write, so one antivirus exclusion covers it.
const BASE = join(tmpdir(), 'factory-tests');

mkdirSync(BASE, { recursive: true });
const root = mkdtempSync(join(BASE, 'run-'));
try {
  const template = buildTemplate(join(root, 'template'));
  const files = readdirSync(TESTS)
    .filter((f) => f.endsWith('.test.mjs'))
    .map((f) => join(TESTS, f));
  const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], {
    cwd: dirname(TESTS),
    env: { ...process.env, TEST_SANDBOX_TEMPLATE: template },
    stdio: 'inherit',
  });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
