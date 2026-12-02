#!/usr/bin/env node
// `gh` falso para los tests. Lee y guarda su estado en el JSON de FAKE_GH_STATE
// y registra cada llamada en `calls`. Ver tests/README.md.

import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_GH_STATE;
if (!file) {
  process.stderr.write('fake gh: falta FAKE_GH_STATE\n');
  process.exit(2);
}
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls ??= [];
state.calls.push(args);

const save = () => writeFileSync(file, JSON.stringify(state, null, 2));
const out = (v) => {
  save();
  process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
  process.exit(0);
};
const fail = (msg, code = 1) => {
  save();
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const pick = (obj, fields) =>
  fields ? Object.fromEntries(fields.split(',').map((f) => [f, obj[f] ?? null])) : obj;
const is = (...prefix) => prefix.every((p, i) => args[i] === p);

if (is('issue', 'view')) {
  const n = args[2];
  const issue = state.issues?.[n];
  if (!issue)
    fail(
      `GraphQL: Could not resolve to an issue or pull request with the number of ${n}. (repository.issue)`,
    );
  out(
    pick(
      {
        number: Number(n),
        state: 'OPEN',
        labels: [],
        comments: [],
        body: '',
        url: `https://github.com/${flag('-R')}/issues/${n}`,
        ...issue,
      },
      flag('--json'),
    ),
  );
} else if (is('api', 'user')) {
  out(state.user ?? { login: 'tester' });
} else {
  fail(`fake gh: comando no soportado: gh ${args.join(' ')}`);
}
