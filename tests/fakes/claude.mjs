#!/usr/bin/env node
// `claude` falso para los tests. El guion (JSON en FAKE_CLAUDE_SCENARIO) dice
// qué hace cada agente; cada invocación se registra en FAKE_CLAUDE_LOG.
//
// Guion: { "<agente>": acción | [acción, acción, ...] }   (lista: una por invocación)
// Acción: {
//   "verdict": "pass" | "fail" | "needs_info",   // escribe <artifact>.json
//   "artifact": "review",                       // nombre del JSON (por defecto, el agente)
//   "extra": { ... },                            // campos añadidos al JSON
//   "missing": true,                             // no escribe el JSON
//   "hang": true,                                // no termina nunca (timeout)
//   "edit": { "ruta": "contenido" },             // escribe archivos en el cwd (worktree)
//   "exit": 0,                                   // código de salida
//   "stream": [ { ... }, ... ],                  // eventos stream-json extra, tal cual
//   "text": "..."                                // texto final del agente (evento assistant)
// }

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const i = args.indexOf('--agent');
const agent = i === -1 ? null : args[i + 1];

const logFile = process.env.FAKE_CLAUDE_LOG;
const scenario = process.env.FAKE_CLAUDE_SCENARIO
  ? JSON.parse(readFileSync(process.env.FAKE_CLAUDE_SCENARIO, 'utf8'))
  : {};

let count = 0;
if (logFile && existsSync(logFile)) {
  count = readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.agent === agent).length;
}
if (logFile) {
  appendFileSync(
    logFile,
    `${JSON.stringify({ agent, args, cwd: process.cwd(), env: pickEnv() })}\n`,
  );
}

const entry = scenario[agent];
const action = (Array.isArray(entry) ? entry[Math.min(count, entry.length - 1)] : entry) ?? {
  verdict: 'pass',
};

process.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', agent })}\n`);
for (const event of action.stream ?? []) process.stdout.write(`${JSON.stringify(event)}\n`);
if (action.text !== undefined) {
  process.stdout.write(
    `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: action.text }] } })}\n`,
  );
}

for (const [path, content] of Object.entries(action.edit ?? {})) {
  const target = join(process.cwd(), path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

if (action.hang) {
  setInterval(() => {}, 1 << 30);
} else {
  if (!action.missing && action.verdict && process.env.FACTORY_RUN_DIR) {
    const name = action.artifact ?? agent;
    writeFileSync(
      join(process.env.FACTORY_RUN_DIR, `${name}.json`),
      JSON.stringify({ verdict: action.verdict, ...action.extra }),
    );
  }
  process.stdout.write(
    `${JSON.stringify({ type: 'result', subtype: 'success', result: `fake ${agent}: ${action.verdict ?? 'sin veredicto'}` })}\n`,
  );
  // No process.exit(): con stdout en pipe la escritura es asíncrona en Linux y el exit
  // corta la salida a 64 KiB (la línea de 300 KB llegaba partida; ver A6).
  process.exitCode = action.exit ?? 0;
}

function pickEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('FACTORY_')));
}
