#!/usr/bin/env node
// `codex` falso para los tests. Lee la entrada estándar completa (el agente y el
// prompt concatenados), la registra en FAKE_CODEX_LOG junto con sus argumentos y
// escribe un veredicto `pass` en FACTORY_RUN_DIR/build.json. Asume un único paso
// de agente llamado `build`, que es lo que usan los tests.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const stdin = readFileSync(0, 'utf8');

if (process.env.FAKE_CODEX_LOG) {
  appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ args, stdin })}\n`);
}

writeFileSync(join(process.env.FACTORY_RUN_DIR, 'build.json'), JSON.stringify({ verdict: 'pass' }));
process.stdout.write('fake codex: pass\n');
