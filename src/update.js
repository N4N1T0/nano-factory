// `factory --version` and `factory update`: the package's own version and its global update.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { binCommand } from './bin.js';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const PREFIX = installPrefix();
const INSTALL = ['install', '-g', ...(PREFIX ? ['--prefix', PREFIX] : []), `${PKG.name}@latest`];

// npm's global layout is <prefix>/lib/node_modules on POSIX and <prefix>/node_modules on Windows;
// installing into the prefix factory already lives in avoids npm's default one (often root-owned).
function installPrefix() {
  const modules = dirname(fileURLToPath(new URL('..', import.meta.url)));
  if (basename(modules) !== 'node_modules') return null;
  const up = dirname(modules);
  if (process.platform === 'win32') return up;
  return basename(up) === 'lib' ? dirname(up) : null;
}

/** Version of the installed package, from its package.json. */
export const version = () => PKG.version;

function npm(args, stdout) {
  const { cmd, args: full } = binCommand('npm', args);
  const opts = { stdio: ['ignore', stdout, 'inherit'], encoding: 'utf8' };
  // npm is npm.cmd on Windows, which spawn only runs through a shell; the args are fixed strings.
  const r =
    process.platform === 'win32' && cmd === 'npm'
      ? spawnSync([cmd, ...full].join(' '), { ...opts, shell: true })
      : spawnSync(cmd, full, opts);
  if (r.error) {
    console.error(`Could not run npm: ${r.error.message}`);
    return { code: 1 };
  }
  return { code: r.status ?? 1, stdout: r.stdout };
}

/**
 * Updates the global install, in the prefix factory runs from, to the latest published version. Returns the exit code;
 * npm's stderr and failing exit code pass through. With `dry`, only reports.
 */
export function update({ dry = false } = {}) {
  const view = npm(['view', PKG.name, 'version'], 'pipe');
  if (view.code) return view.code;
  const latest = view.stdout.trim();
  if (latest === PKG.version) {
    console.log(`already up to date (${PKG.version})`);
    return 0;
  }
  if (dry) {
    console.log(`${PKG.version} → ${latest}. Would run: npm ${INSTALL.join(' ')}`);
    return 0;
  }
  const install = npm(INSTALL, 'inherit');
  if (install.code) return install.code;
  console.log(`updated ${PKG.version} → ${latest}`);
  console.log('restart running daemons: factory stop && factory start');
  return 0;
}
