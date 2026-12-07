// `factory --version` and `factory update`: the package's own version and its global update.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { binCommand } from './bin.js';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const INSTALL = ['install', '-g', `${PKG.name}@latest`];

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
 * Updates the global install to the latest published version. Returns the exit code;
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
