#!/usr/bin/env node
// Guard de prepublishOnly: rechaza publicar una versión que ya existe en el registro
// antes de que npm pida el OTP. Criterio: `npm view <nombre>@<versión> version`.
//   - Éxito → versión ya publicada → bloquea (exit 1).
//   - E404 → versión no publicada (o paquete nuevo) → pasa (exit 0).
//   - Otro error (red, registro caído, auth) → no decidible → bloquea (exit 1), fallar cerrado.
// Uso: node scripts/prepublish-guard.mjs   (lo ejecuta npm en `npm publish`)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(raiz, 'package.json'), 'utf8'));
const especificacion = `${pkg.name}@${pkg.version}`;

// npm define npm_execpath al ejecutar scripts. En Windows `npm` es npm.cmd, que
// spawn sin shell no ejecuta: se llama al CLI de npm con process.execPath.
// Sin npm_execpath (ejecución manual), se usa `npm` con shell.
function consultarRegistro() {
  const args = ['view', especificacion, 'version'];
  const cliNpm = process.env.npm_execpath;
  const resultado = cliNpm
    ? spawnSync(process.execPath, [cliNpm, ...args], { encoding: 'utf8' })
    : spawnSync('npm', args, { encoding: 'utf8', shell: true });
  // Los avisos de npm (`npm warn ...`) no cambian el resultado: se quitan del stderr.
  const stderr = (resultado.stderr ?? '')
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter((linea) => linea && !/^npm warn/i.test(linea))
    .join('\n');
  return { ...resultado, stderr, stdout: (resultado.stdout ?? '').trim() };
}

function bloquear(mensaje) {
  process.stderr.write(`prepublish-guard: ${mensaje}\n`);
  process.exit(1);
}

const r = consultarRegistro();

if (r.error) {
  bloquear(
    `no se pudo ejecutar npm para comprobar ${especificacion}: ${r.error.message}. ` +
      'Reintenta. Si no hay red, `npm publish --ignore-scripts` salta este guard bajo tu responsabilidad.',
  );
}

if (r.status === 0) {
  const versiones = r.stdout.split(/\r?\n/).map((linea) => linea.trim());
  if (versiones.includes(pkg.version)) {
    bloquear(
      `la versión ${pkg.version} de ${pkg.name} ya está publicada en el registro. ` +
        'Sube la versión en package.json antes de publicar.',
    );
  }
  bloquear(
    `respuesta inesperada del registro para ${especificacion}: "${r.stdout}". ` +
      'No se puede confirmar que la versión no exista.',
  );
}

if (/E404|404 Not Found/.test(r.stderr)) {
  process.stdout.write(`prepublish-guard: ${especificacion} no está publicada; se continúa.\n`);
  process.exit(0);
}

bloquear(
  `no se pudo comprobar ${especificacion} en el registro:\n${r.stderr || `(código de salida ${r.status})`}\n` +
    'Reintenta. Si no hay red, `npm publish --ignore-scripts` salta este guard bajo tu responsabilidad.',
);
