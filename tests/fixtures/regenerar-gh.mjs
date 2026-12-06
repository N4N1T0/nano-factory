#!/usr/bin/env node
// Regenera el snapshot del contrato de `gh` a partir de `gh <comando> --help`:
// flags (y si toman valor) y campos admitidos por --json. Lo usa el fake de
// `gh` (tests/fakes/gh.mjs) para rechazar lo que el `gh` real no admite.
//
// Uso manual, tras cambiar la versión de `gh` o las flags que usa la factory:
//   node tests/fixtures/regenerar-gh.mjs
// No se ejecuta en `npm test` ni en CI: depende de la `gh` instalada. Ver tests/README.md.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Subcomandos que usa la factory (src/). Añadir uno aquí cuando src/ empiece a usarlo.
const COMANDOS = [
  'pr create',
  'pr edit',
  'pr view',
  'pr list',
  'issue view',
  'issue list',
  'issue edit',
  'issue comment',
  'label create',
  'api',
];

const gh = (args) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Separa el texto de `--help` en secciones: cabecera en mayúsculas al inicio de línea.
function secciones(texto) {
  const out = {};
  let actual = null;
  for (const linea of texto.split('\n')) {
    if (/^[A-Z][A-Z ]*$/.test(linea)) {
      actual = linea;
      out[actual] = [];
    } else if (actual && linea.trim() !== '') {
      out[actual].push(linea);
    }
  }
  return out;
}

// Una flag: `  -R, --repo [HOST/]OWNER/REPO   ...` (toma valor) o
// `      --help[=true|false]   ...` (booleana, sin valor).
const FLAG = /^\s+(?:-([A-Za-z]),\s+)?--([a-z][a-z-]*)(\[=true\|false\])?(.*)$/;

function flagsDe(lineas) {
  const flags = {};
  for (const linea of lineas) {
    const m = FLAG.exec(linea);
    if (!m) continue;
    const tomaValor = !m[3] && m[4].trim() !== '';
    flags[`--${m[2]}`] = tomaValor;
    if (m[1]) flags[`-${m[1]}`] = tomaValor;
  }
  return Object.fromEntries(Object.entries(flags).sort(([a], [b]) => a.localeCompare(b)));
}

function camposJson(lineas) {
  return lineas
    .join(' ')
    .split(/[\s,]+/)
    .filter(Boolean)
    .sort();
}

const version = /gh version (\S+)/.exec(gh(['--version']))[1];
const comandos = {};
for (const comando of COMANDOS) {
  const s = secciones(gh([...comando.split(' '), '--help']));
  const entrada = { flags: flagsDe([...(s.FLAGS ?? []), ...(s['INHERITED FLAGS'] ?? [])]) };
  if (s['JSON FIELDS']) entrada.json = camposJson(s['JSON FIELDS']);
  comandos[comando] = entrada;
}

const salida = {
  gh: version,
  generado: new Date().toISOString().slice(0, 10),
  nota: 'Generado por tests/fixtures/regenerar-gh.mjs a partir de `gh <comando> --help`. No editar a mano.',
  comandos,
};

const destino = join(dirname(fileURLToPath(import.meta.url)), `gh-${version}.json`);
writeFileSync(destino, `${JSON.stringify(salida, null, 2)}\n`);
process.stdout.write(`snapshot de gh ${version}: ${destino}\n`);
