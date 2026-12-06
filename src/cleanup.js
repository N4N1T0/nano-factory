// Limpieza de worktrees y ramas de issues cuya PR ya está mergeada (`cleanup` de factory.yaml).
// Solo toca ramas `factory/issue-N` con una PR mergeada hace al menos `after_hours`.
// Una PR cerrada sin merge, un worktree de un fallo o un issue en curso no se tocan.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { ghJson } from './github.js';
import { lockFile, pidAlive } from './lock.js';
import { branchFor } from './pr.js';

const BRANCH = /^factory\/issue-(\d+)$/;
const WORKTREE = /^issue-(\d+)$/;

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Números de issue con algo que limpiar: worktrees, ramas locales y ramas en origin.
function inventario(config, cwd) {
  const worktrees = new Map(); // número -> ruta
  const dir = resolve(cwd, config.workdir);
  if (existsSync(dir)) {
    for (const entrada of readdirSync(dir)) {
      const m = WORKTREE.exec(entrada);
      if (m) worktrees.set(Number(m[1]), resolve(dir, entrada));
    }
  }
  const locales = new Set(
    git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/factory/'], cwd)
      .stdout.split('\n')
      .map((l) => l.trim())
      .filter((l) => BRANCH.test(l)),
  );
  const remotas = new Set(
    git(['ls-remote', '--heads', 'origin'], cwd)
      .stdout.split('\n')
      .map((l) => l.split('\t')[1]?.replace('refs/heads/', '') ?? '')
      .filter((l) => BRANCH.test(l)),
  );
  const numeros = new Set([
    ...worktrees.keys(),
    ...[...locales, ...remotas].map((b) => Number(BRANCH.exec(b)[1])),
  ]);
  return { numeros: [...numeros].sort((a, b) => a - b), worktrees, locales, remotas };
}

// Última PR mergeada cuya rama head es factory/issue-N, o null.
function prMergeada(config, numero) {
  const prs = ghJson([
    'pr',
    'list',
    '-R',
    config.repo,
    '--state',
    'merged',
    '--head',
    branchFor(numero),
    '--json',
    'number,mergedAt',
  ]);
  return (
    prs
      .filter((p) => p.mergedAt)
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))[0] ?? null
  );
}

// Ejecuta una pasada de limpieza. `dryRun` solo lista lo que haría.
export function limpiar(
  config,
  { cwd, dryRun = false, log = (l) => process.stdout.write(`${l}\n`) },
) {
  const opts = config.cleanup;
  const workdir = resolve(cwd, config.workdir);
  const inv = inventario(config, cwd);
  const hechos = { worktrees: 0, ramas_locales: 0, ramas_remotas: 0 };
  const prefijo = dryRun ? '[limpieza dry-run]' : '[limpieza]';

  for (const numero of inv.numeros) {
    const rama = branchFor(numero);
    try {
      // Un issue en curso tiene su lock vivo: no se toca nada de él.
      const lock = lockFile(workdir, numero);
      if (existsSync(lock)) {
        const pid = Number((readFileSync(lock, 'utf8') || '').trim() || '0');
        if (pid > 0 && pidAlive(pid)) continue;
      }

      const pr = prMergeada(config, numero);
      if (!pr) continue; // sin PR mergeada no hay nada que limpiar
      const horas = (Date.now() - Date.parse(pr.mergedAt)) / 3600000;
      if (horas < opts.after_hours) continue;

      // 1. Worktree (antes que la rama: git no borra una rama en uso).
      const wt = inv.worktrees.get(numero);
      if (opts.worktrees && wt) {
        if (dryRun) log(`${prefijo} #${numero}: borraría el worktree ${wt}`);
        else {
          git(['worktree', 'remove', '--force', wt], cwd);
          rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
          log(`${prefijo} #${numero}: worktree borrado`);
        }
        hechos.worktrees++;
      }

      // 2. Rama local. Con squash merge `git branch -d` se niega (la rama no es ancestro de
      // la base), así que se usa -D, pero solo tras confirmar que la PR está mergeada.
      if (opts.local_branches && inv.locales.has(rama)) {
        if (dryRun) log(`${prefijo} #${numero}: borraría la rama local ${rama}`);
        else {
          const r = git(['branch', '-D', rama], cwd);
          if (r.code !== 0) log(`${prefijo} #${numero}: no se borra ${rama}: ${r.stderr.trim()}`);
          else log(`${prefijo} #${numero}: rama local ${rama} borrada`);
        }
        hechos.ramas_locales++;
      }

      // 3. Rama remota.
      if (opts.remote_branches && inv.remotas.has(rama)) {
        if (dryRun) log(`${prefijo} #${numero}: borraría la rama remota ${rama}`);
        else {
          const r = git(['push', 'origin', '--delete', rama], cwd);
          if (r.code !== 0)
            log(`${prefijo} #${numero}: no se borra ${rama} en origin: ${r.stderr.trim()}`);
          else log(`${prefijo} #${numero}: rama remota ${rama} borrada`);
        }
        hechos.ramas_remotas++;
      }
    } catch (err) {
      log(`${prefijo} #${numero}: error: ${err.message}`);
    }
  }

  const resumen = `worktrees ${hechos.worktrees}, ramas locales ${hechos.ramas_locales}, ramas remotas ${hechos.ramas_remotas}`;
  log(`${prefijo} resumen: ${inv.numeros.length ? resumen : 'nada que limpiar'}`);
  return hechos;
}
