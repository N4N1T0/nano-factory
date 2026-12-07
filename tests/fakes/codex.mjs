#!/usr/bin/env node
// Fake `codex` for the tests. Reads the whole standard input (the agent and the
// prompt concatenated), records it in FAKE_CODEX_LOG together with its arguments and
// writes a `pass` verdict to FACTORY_RUN_DIR/build.json. It assumes a single agent step
// called `build`, which is what the tests use.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const stdin = readFileSync(0, 'utf8');

if (process.env.FAKE_CODEX_LOG) {
  appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ args, stdin })}\n`);
}

writeFileSync(join(process.env.FACTORY_RUN_DIR, 'build.json'), JSON.stringify({ verdict: 'pass' }));
process.stdout.write('fake codex: pass\n');
