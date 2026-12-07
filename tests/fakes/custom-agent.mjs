#!/usr/bin/env node
// Fake agent for the `custom` harness. The command template (`harness_command`) launches
// it through the shell, with the agent name and the path of context.md. It prints its
// arguments and writes a `pass` verdict for that agent into FACTORY_RUN_DIR.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [agent, promptFile] = process.argv.slice(2);

process.stdout.write(`custom: ${agent} ${promptFile}\n`);
writeFileSync(
  join(process.env.FACTORY_RUN_DIR, `${agent}.json`),
  JSON.stringify({ verdict: 'pass' }),
);
