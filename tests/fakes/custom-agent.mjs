#!/usr/bin/env node
// Agente falso para el harness `custom`. Lo lanza la plantilla de comando
// (`harness_command`) a través de la shell, con el nombre del agente y la ruta
// de context.md. Imprime sus argumentos y escribe un veredicto `pass` para
// ese agente en FACTORY_RUN_DIR.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [agent, promptFile] = process.argv.slice(2);

process.stdout.write(`custom: ${agent} ${promptFile}\n`);
writeFileSync(
  join(process.env.FACTORY_RUN_DIR, `${agent}.json`),
  JSON.stringify({ verdict: 'pass' }),
);
