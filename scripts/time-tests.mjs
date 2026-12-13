// Times the test suite: `npm test` as a whole, then each test file on its own.
// Usage: node scripts/time-tests.mjs [--total]   (--total skips the per-file pass)

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism, cpus, release, totalmem, type } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function time(command, args, options) {
  const start = performance.now();
  const r = spawnSync(command, args, { cwd: ROOT, stdio: 'ignore', ...options });
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  return { seconds, result: r.status === 0 ? 'pass' : 'FAIL' };
}

const gib = Math.round(totalmem() / 2 ** 30);
console.log(`${cpus()[0].model.trim()}, ${availableParallelism()} threads, ${gib} GB RAM`);
console.log(`${type()} ${release()}, Node ${process.version}\n`);

const total = time('npm test', [], { shell: true });
console.log(`npm test: ${total.seconds} s (${total.result})`);
let failed = total.result === 'FAIL';

if (!process.argv.includes('--total')) {
  console.log('\n| File (run alone) | Seconds | Result |\n| --- | ---: | --- |');
  const files = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.test.mjs'));
  for (const file of files) {
    const t = time(process.execPath, ['--test', join('tests', file)]);
    failed ||= t.result === 'FAIL';
    console.log(`| ${file} | ${t.seconds} | ${t.result} |`);
  }
}

process.exitCode = failed ? 1 : 0;
