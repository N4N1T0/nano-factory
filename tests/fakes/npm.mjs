#!/usr/bin/env node
// Fake `npm` for the tests. Records every call in FAKE_NPM_LOG.
// `view <pkg> version` prints FAKE_NPM_LATEST. `install` exits with FAKE_NPM_INSTALL_EXIT
// (default 0), writing `npm ERR! fake install failure` to stderr when it is not 0.
// Any other subcommand fails, so a call outside these two shows up in the tests.

import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_NPM_LOG) appendFileSync(process.env.FAKE_NPM_LOG, `${JSON.stringify(args)}\n`);

if (args[0] === 'view') {
  process.stdout.write(`${process.env.FAKE_NPM_LATEST}\n`);
} else if (args[0] === 'install') {
  const code = Number(process.env.FAKE_NPM_INSTALL_EXIT ?? 0);
  if (code) process.stderr.write('npm ERR! fake install failure\n');
  process.exitCode = code;
} else {
  process.stderr.write(`fake npm: unexpected subcommand ${args[0]}\n`);
  process.exitCode = 1;
}
