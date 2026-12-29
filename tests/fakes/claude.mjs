#!/usr/bin/env node
// Fake `claude` for the tests. The script (JSON in FAKE_CLAUDE_SCENARIO) says
// what each agent does; every invocation is recorded in FAKE_CLAUDE_LOG.
//
// Script: { "<agent>": action | [action, action, ...] }   (list: one per invocation)
// Action: {
//   "verdict": "pass" | "fail" | "needs_info",   // writes <artifact>.json
//   "artifact": "review",                       // name of the JSON (default: the agent)
//   "extra": { ... },                            // fields added to the JSON
//   "missing": true,                             // does not write the JSON
//   "stray": ["plan.md"],                        // writes the JSON and these files inside the
//                                                // worktree, under the run dir's `.factory/…` path
//   "occupy": ["usage.jsonl"],                   // makes a directory of that name in the run dir,
//                                                // so the factory cannot append to that file
//   "hang": true,                                // never exits (timeout)
//   "edit": { "path": "content" },               // writes files in the cwd (worktree)
//   "output": { "path": "content" },             // writes files in the run dir (FACTORY_RUN_DIR)
//   "killFactory": true,                         // kills the factory that launched it, then exits
//   "exit": 0,                                   // exit code
//   "stream": [ { ... }, ... ],                  // extra stream-json events, as is
//   "text": "...",                               // final text of the agent (assistant event)
//   "result": { ... }                            // the final result event, as is (usage, cost…)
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

for (const name of action.occupy ?? []) {
  mkdirSync(join(process.env.FACTORY_RUN_DIR, name), { recursive: true });
}

for (const [path, content] of Object.entries(action.edit ?? {})) {
  const target = join(process.cwd(), path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

for (const [path, content] of Object.entries(action.output ?? {})) {
  const target = join(process.env.FACTORY_RUN_DIR, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

if (action.killFactory) {
  process.kill(process.ppid, 'SIGKILL');
  process.exit(0);
}

if (action.hang) {
  setInterval(() => {}, 1 << 30);
} else {
  if (!action.missing && action.verdict && process.env.FACTORY_RUN_DIR) {
    const name = action.artifact ?? agent;
    let dir = process.env.FACTORY_RUN_DIR;
    if (action.stray) {
      dir = join(process.cwd(), dir.slice(dir.indexOf('.factory')));
      mkdirSync(dir, { recursive: true });
      for (const file of action.stray) writeFileSync(join(dir, file), `stray ${file}\n`);
    }
    writeFileSync(
      join(dir, `${name}.json`),
      JSON.stringify({ verdict: action.verdict, ...action.extra }),
    );
  }
  process.stdout.write(
    `${JSON.stringify(action.result ?? { type: 'result', subtype: 'success', result: `fake ${agent}: ${action.verdict ?? 'no verdict'}` })}\n`,
  );
  // No process.exit(): with stdout in a pipe the write is asynchronous on Linux, and exit
  // cuts the output at 64 KiB (the 300 KB line arrived split; see A6).
  process.exitCode = action.exit ?? 0;
}

function pickEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k.startsWith('FACTORY_') || k.endsWith('_TOKEN')),
  );
}
