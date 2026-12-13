// `npm test`: creates the run's folder (with the sandbox template), runs the test files under
// `node --test` and deletes the folder. The longest files are launched in several parts.
// `--skip=a,b` leaves out `a.test.mjs` and `b.test.mjs`; other flags are passed on to `node --test`.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRunRoot } from './helpers/sandbox.mjs';

const TESTS = dirname(fileURLToPath(import.meta.url));
// Parts each long file is launched in. They must import `test` from `helpers/shard.mjs`.
const SHARDS = { cleanup: 2, config: 3, daemon: 2, init: 4, run: 6, usage: 3 };

/** The paths `node --test` has to launch for `file`: itself, or one entry file per part. */
function entries(root, file) {
  const name = file.slice(0, -'.test.mjs'.length);
  const parts = SHARDS[name] ?? 1;
  if (parts === 1) return [join(TESTS, file)];
  // Without it, every part would run all the tests of the file, and still pass.
  if (
    !/^import \{ test \} from '\.\/helpers\/shard\.mjs';/m.test(
      readFileSync(join(TESTS, file), 'utf8'),
    )
  )
    throw new Error(`${file} is in SHARDS but does not import \`test\` from helpers/shard.mjs`);
  const url = pathToFileURL(join(TESTS, file)).href;
  return Array.from({ length: parts }, (_, i) => {
    const entry = join(root, 'parts', `${name}-${i + 1}of${parts}.test.mjs`);
    writeFileSync(
      entry,
      `process.env.TEST_SHARD = '${i + 1}/${parts}';\nawait import(${JSON.stringify(url)});\n`,
    );
    return entry;
  });
}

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
  mkdirSync(join(root, 'parts'));
  const all = readdirSync(TESTS);
  // A mistyped name would silently leave its file in one part.
  const unknown = Object.keys(SHARDS).filter((n) => !all.includes(`${n}.test.mjs`));
  if (unknown.length) throw new Error(`SHARDS names no test file: ${unknown.join(', ')}`);
  const files = all
    .filter((f) => f.endsWith('.test.mjs') && !skipped.includes(f))
    .flatMap((f) => entries(root, f));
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
