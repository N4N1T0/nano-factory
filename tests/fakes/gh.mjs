#!/usr/bin/env node
// `gh` falso para los tests. Lee y guarda su estado en el JSON de FAKE_GH_STATE
// y registra cada llamada en `calls`. Ver tests/README.md.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_GH_STATE;
if (!file) {
  process.stderr.write('fake gh: falta FAKE_GH_STATE\n');
  process.exit(2);
}
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls ??= [];
state.calls.push(args);

// Escritura atómica: los tests leen el estado mientras el daemon aún puede estar guardándolo.
const save = () => {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, file);
};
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

// Contrato de la `gh` real (flags y campos de --json) generado por
// tests/fixtures/regenerar-gh.mjs. Lo que no figure aquí, el `gh` real no lo admite.
const CONTRATO = new URL('../fixtures/gh-2.106.0.json', import.meta.url);
const { comandos } = JSON.parse(readFileSync(CONTRATO, 'utf8'));

// Comprueba las flags y los campos de --json contra el contrato, como haría `gh`.
// Una flag que toma valor consume el token siguiente, así que un valor que empieza
// por `-` (p. ej. --body "- item") no se toma por flag.
function validarContrato(argv) {
  const clave = [argv.slice(0, 2).join(' '), argv[0]].find((c) => comandos[c]);
  if (!clave) {
    // Un subcomando que no está en el snapshot no tiene garantía: se falla para
    // que una llamada nueva obligue a añadirla a regenerar-gh.mjs.
    fail(
      `fake gh: subcomando fuera del contrato (tests/fixtures/regenerar-gh.mjs): gh ${argv.join(' ')}`,
    );
  }
  const { flags, json } = comandos[clave];
  for (let i = clave.split(' ').length; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('-') || token === '-') continue;
    const eq = token.indexOf('=');
    const nombre = eq === -1 ? token : token.slice(0, eq);
    if (!Object.hasOwn(flags, nombre)) fail(`unknown flag: ${nombre}`);
    let valor = eq === -1 ? undefined : token.slice(eq + 1);
    if (flags[nombre] && valor === undefined) valor = argv[++i];
    if (nombre === '--json' && json) {
      for (const campo of String(valor ?? '').split(',')) {
        if (!json.includes(campo)) fail(`Unknown JSON field: "${campo}"`);
      }
    }
  }
}
validarContrato(args);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const flagAll = (name) => {
  const vals = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) vals.push(args[i + 1]);
  }
  return vals.length ? vals : null;
};
const pick = (obj, fields) =>
  fields ? Object.fromEntries(fields.split(',').map((f) => [f, obj[f] ?? null])) : obj;
const is = (...prefix) => prefix.every((p, i) => args[i] === p);

const notFound = (msg) => fail(`gh: ${msg} (HTTP 404)`);

if (is('issue', 'list')) {
  const label = flag('--label');
  const fields = flag('--json');
  const list = Object.entries(state.issues ?? {}).map(([n, issue]) => ({
    number: Number(n),
    ...issue,
  }));
  const filtered = label
    ? list.filter((i) => (i.labels ?? []).some((l) => l.name.toLowerCase() === label.toLowerCase()))
    : list;
  out(
    JSON.stringify(
      filtered.map((i) =>
        pick({ number: i.number, title: i.title ?? '', body: i.body ?? '', ...i }, fields),
      ),
    ),
  );
} else if (is('issue', 'view')) {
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
} else if (is('issue', 'edit')) {
  const n = args[2];
  const issue = state.issues?.[n];
  if (!issue) fail(`GraphQL: Could not resolve to an issue with the number of ${n}.`);
  issue.labels ??= [];
  const removeLabels = (flagAll('--remove-label') ?? []).map((l) => l.toLowerCase());
  const addLabels = flagAll('--add-label') ?? [];
  issue.labels = issue.labels.filter((l) => !removeLabels.includes(l.name.toLowerCase()));
  for (const l of addLabels) {
    if (!issue.labels.some((x) => x.name.toLowerCase() === l.toLowerCase())) {
      issue.labels.push({ name: l });
    }
  }
  save();
  out('');
} else if (is('issue', 'comment')) {
  const n = args[2];
  const issue = state.issues?.[n];
  if (!issue) fail(`GraphQL: Could not resolve to an issue with the number of ${n}.`);
  issue.comments ??= [];
  const body = flag('--body');
  if (body !== undefined) {
    issue.comments.push({ body, author: { login: state.user?.login ?? 'tester' } });
  }
  save();
  out('');
} else if (is('label', 'create')) {
  const name = args[2];
  const color = flag('--color');
  const description = flag('--description');
  state.labels ??= [];
  if (!state.labels.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
    state.labels.push({ name, color, description });
  }
  out('');
} else if (is('pr', 'create')) {
  const repo = flag('-R');
  const title = flag('--title');
  const body = flag('--body');
  const head = flag('--head');
  const nums = (state.pulls ?? []).map((p) => p.number);
  const number = nums.length ? Math.max(...nums) + 1 : 1;
  const [headOwner, headRef] = (head ?? '').split(':');
  const pull = {
    number,
    title: title ?? '',
    body: body ?? '',
    state: 'open',
    head: { ref: headRef ?? head ?? '', repo: headOwner },
    base: { ref: flag('--base') ?? 'main', repo },
    url: `https://github.com/${repo}/pull/${number}`,
    html_url: `https://github.com/${repo}/pull/${number}`,
  };
  state.pulls ??= [];
  state.pulls.push(pull);
  save();
  // Como gh real: imprime la URL de la PR (no admite --json).
  out(pull.url);
} else if (is('pr', 'view')) {
  const ref = args[2];
  const pull = (state.pulls ?? []).find((p) => p.url === ref || String(p.number) === ref);
  if (!pull) notFound(`Pull request not found: ${ref}`);
  out(JSON.stringify({ number: pull.number, url: pull.url }));
} else if (is('pr', 'edit')) {
  const number = Number(args[2]);
  const title = flag('--title');
  const body = flag('--body');
  state.pulls ??= [];
  const pull = state.pulls.find((p) => p.number === number);
  if (!pull) notFound(`Pull request not found: ${number}`);
  if (title !== undefined) pull.title = title;
  if (body !== undefined) pull.body = body;
  save();
  out('');
} else if (is('pr', 'list')) {
  // Como gh real: --state (open, closed, merged, all) y --head filtran; --json elige campos.
  const estado = (flag('--state') ?? 'open').toLowerCase();
  const head = flag('--head');
  const prs = (state.pulls ?? [])
    .map((p) => ({
      number: p.number,
      headRefName: p.head?.ref ?? '',
      state: p.merged_at ? 'MERGED' : String(p.state ?? 'open').toUpperCase(),
      mergedAt: p.merged_at ?? null,
    }))
    .filter(
      (p) =>
        (estado === 'all' || p.state.toLowerCase() === estado) &&
        (head === undefined || p.headRefName === head),
    );
  out(JSON.stringify(prs.map((p) => pick(p, flag('--json')))));
} else if (is('api')) {
  api(args[1]);
} else {
  fail(`fake gh: comando no soportado: gh ${args.join(' ')}`);
}

function api(path) {
  const rawPath = (path ?? '').split('?')[0];
  const seg = rawPath.split('/').filter(Boolean);

  if (seg[0] === 'user' && seg.length === 1) out(state.user ?? { login: 'tester' });
  if (seg[0] === 'users' && seg[1]) {
    const login = seg[1];
    if ((state.users ?? []).includes(login)) out({ login });
    notFound(`Could not resolve to a user: ${login}`);
  }
  if (seg[0] !== 'repos') fail(`fake gh: api no soportada: ${path}`);

  const [, , , ...rest] = seg;
  if (rest.length === 0) out(state.repo ?? { permissions: { push: true } });
  if (rest[0] === 'branches' && rest[1]) {
    const base = rest[1];
    if ((state.branches ?? ['main']).includes(base)) out({ name: base });
    notFound(`Could not resolve to a branch: ${base}`);
  }
  if (rest[0] === 'labels') out(state.labels ?? []);
  if (rest[0] === 'contents') contents(rest.slice(1).join('/'));
  if (rest[0] === 'collaborators' && rest[1]) {
    const login = rest[1];
    if ((state.collaborators ?? []).includes(login)) out('');
    notFound(`Could not resolve to a collaborator: ${login}`);
  }
  if (rest[0] === 'pulls') out(state.pulls ?? []);
  if (rest[0] === 'issues' && rest[1] && rest[2] === 'events') {
    const n = rest[1];
    const issue = state.issues?.[n];
    if (!issue) notFound(`Could not resolve to an issue with the number of ${n}.`);
    const actor = state.user?.login ?? 'tester';
    const events = (issue.labels ?? []).map((l) => ({
      event: 'labeled',
      label: { name: l.name },
      actor: { login: actor },
      created_at: new Date().toISOString(),
    }));
    out(events);
  }
  fail(`fake gh: api no soportada: ${path}`);
}

function contents(path) {
  const files = state.files ?? {};
  if (Object.hasOwn(files, path)) {
    out({
      name: path.split('/').pop(),
      path,
      type: 'file',
      encoding: 'base64',
      content: Buffer.from(files[path], 'utf8').toString('base64'),
    });
  }
  const prefix = path.endsWith('/') ? path : `${path}/`;
  const children = Object.keys(files)
    .filter((k) => k.startsWith(prefix))
    .map((k) => ({ name: k.slice(prefix.length).split('/')[0], path: k, type: 'file' }));
  if (children.length) {
    const seen = new Set();
    const unique = [];
    for (const c of children) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      unique.push(c);
    }
    out(unique);
  }
  notFound(`Could not resolve to a file: ${path}`);
}
