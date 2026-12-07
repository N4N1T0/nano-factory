#!/usr/bin/env node
// prepublishOnly guard: rejects publishing a version that already exists in the registry
// before npm asks for the OTP. Criterion: `npm view <name>@<version> version`.
//   - Success → version already published → blocks (exit 1).
//   - E404 → version not published (or new package) → passes (exit 0).
//   - Other error (network, registry down, auth) → undecidable → blocks (exit 1), fails closed.
// Usage: node scripts/prepublish-guard.mjs   (npm runs it on `npm publish`)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(raiz, 'package.json'), 'utf8'));
const especificacion = `${pkg.name}@${pkg.version}`;

// npm sets npm_execpath when running scripts. On Windows `npm` is npm.cmd, which
// spawn without a shell does not run: the npm CLI is called with process.execPath.
// Without npm_execpath (manual run), `npm` is used with a shell.
function consultarRegistro() {
  const args = ['view', especificacion, 'version'];
  const cliNpm = process.env.npm_execpath;
  const result = cliNpm
    ? spawnSync(process.execPath, [cliNpm, ...args], { encoding: 'utf8' })
    : spawnSync('npm', args, { encoding: 'utf8', shell: true });
  // npm warnings (`npm warn ...`) do not change the result: they are stripped from stderr.
  const stderr = (result.stderr ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^npm warn/i.test(line))
    .join('\n');
  return { ...result, stderr, stdout: (result.stdout ?? '').trim() };
}

function bloquear(message) {
  process.stderr.write(`prepublish-guard: ${message}\n`);
  process.exit(1);
}

const r = consultarRegistro();

if (r.error) {
  bloquear(
    `could not run npm to check ${especificacion}: ${r.error.message}. ` +
      'Retry. If there is no network, `npm publish --ignore-scripts` skips this guard at your own risk.',
  );
}

if (r.status === 0) {
  const versions = r.stdout.split(/\r?\n/).map((line) => line.trim());
  if (versions.includes(pkg.version)) {
    bloquear(
      `version ${pkg.version} of ${pkg.name} is already published in the registry. ` +
        'Bump the version in package.json before publishing.',
    );
  }
  bloquear(
    `unexpected registry response for ${especificacion}: "${r.stdout}". ` +
      'Cannot confirm that the version does not exist.',
  );
}

if (/E404|404 Not Found/.test(r.stderr)) {
  process.stdout.write(`prepublish-guard: ${especificacion} is not published; continuing.\n`);
  process.exit(0);
}

bloquear(
  `could not check ${especificacion} in the registry:\n${r.stderr || `(exit code ${r.status})`}\n` +
    'Retry. If there is no network, `npm publish --ignore-scripts` skips this guard at your own risk.',
);
