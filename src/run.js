// Ejecución manual de un issue: `factory <número> [--force]`.
// Claim, bloqueo por PID, pipeline y finalización de labels.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gh, ghJson } from './github.js';
import { configuredLabels } from './labels.js';
import { acquireLock, releaseLock } from './lock.js';
import { processIssue } from './pipeline.js';
import { openPr, prAbierta, resolveReviewers, validateShip } from './pr.js';

export function labelNames(config) {
  return configuredLabels(config);
}

function hasLabel(issue, name) {
  return (issue.labels || []).some((l) => l.name.toLowerCase() === name.toLowerCase());
}

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'factory',
  GIT_AUTHOR_EMAIL: 'factory@example.invalid',
  GIT_COMMITTER_NAME: 'factory',
  GIT_COMMITTER_EMAIL: 'factory@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(args, { cwd = process.cwd() } = {}) {
  const r = spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: 'utf8',
  });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function removeWorktree(dir) {
  git(['worktree', 'remove', '--force', dir], { cwd: process.cwd() });
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // mejor esfuerzo
  }
}

// Claim: quita factory-ready y los resultados de ejecuciones anteriores, y añade factory-in-progress.
export function claimIssue(config, number) {
  const args = ['issue', 'edit', String(number), '--repo', config.repo];
  // Quitar sin comprobar antes: gh tolera las labels que no existan en el issue.
  for (const label of [
    config.labels.ready,
    config.labels.failed,
    config.labels.needs_info,
    config.labels.review,
  ]) {
    args.push('--remove-label', label);
  }
  args.push('--add-label', config.labels.in_progress);
  gh(args);
}

// Añade un comentario al issue.
export function commentIssue(config, number, body) {
  gh(['issue', 'comment', String(number), '--repo', config.repo, '--body', body]);
}

export function finalizar(config, number, result) {
  gh([
    'issue',
    'edit',
    String(number),
    '--repo',
    config.repo,
    '--remove-label',
    config.labels.in_progress,
  ]);

  if (result.outcome === 'review') {
    gh([
      'issue',
      'edit',
      String(number),
      '--repo',
      config.repo,
      '--add-label',
      config.labels.review,
    ]);
  } else if (result.outcome === 'failed') {
    gh([
      'issue',
      'edit',
      String(number),
      '--repo',
      config.repo,
      '--add-label',
      config.labels.failed,
    ]);
    const body = `Factory falló en el issue #${number}.\n\n\`\`\`\n${result.log}\n\`\`\``;
    commentIssue(config, number, body);
  } else if (result.outcome === 'needs_info') {
    gh([
      'issue',
      'edit',
      String(number),
      '--repo',
      config.repo,
      '--add-label',
      config.labels.needs_info,
    ]);
    const body = `Factory necesita más información en el issue #${number}.\n\n${result.log}`;
    commentIssue(config, number, body);
  }
}

// Ejecuta el pipeline de un issue por número (modo manual).
export async function runManual(config, number, { force = false } = {}) {
  const issue = ghJson([
    'issue',
    'view',
    String(number),
    '-R',
    config.repo,
    '--json',
    'number,title,body,state,labels,comments',
  ]);

  // Si ya está en progreso y no es --force, se rechaza.
  if (hasLabel(issue, config.labels.in_progress) && !force) {
    throw new Error(
      `el issue ${number} ya está en \`${config.labels.in_progress}\`. Usa \`--force\` para reiniciar.`,
    );
  }

  // Bloqueo por PID (se adquiere antes del claim para serializar).
  acquireLock(config.workdir, number);

  try {
    claimIssue(config, number);

    // Si ya hay una PR abierta de factory/issue-N y no es --force, se rechaza.
    const abierta = prAbierta(config, number);
    if (abierta && !force) {
      finalizar(config, number, { outcome: 'failed', log: `PR ya abierta: ${abierta.url}` });
      const body = `El issue #${number} ya tiene una PR abierta: ${abierta.url}\n\nUsa \`factory ${number} --force\` para actualizarla.`;
      commentIssue(config, number, body);
      return { result: { outcome: 'failed' }, issue };
    }

    const result = await processIssue(config, issue, { force });

    if (result.outcome === 'ship') {
      return publicarPR(config, issue, result, { force });
    }

    finalizar(config, number, result);
    return { result, issue };
  } finally {
    releaseLock(config.workdir, number);
  }
}

// Valida ship.json y publica la PR (commit, push, gh pr create).
export function publicarPR(config, issue, result, { force }) {
  const number = issue.number;
  const shipPath = join(result.execDir, 'ship.json');
  if (!existsSync(shipPath)) {
    finalizar(config, number, {
      outcome: 'failed',
      log: `el paso ship no escribió ${join(result.execDir, 'ship.json')}`,
    });
    commentIssue(
      config,
      number,
      `El paso ship no escribió ship.json en el directorio de ejecución.`,
    );
    return { result: { outcome: 'failed' }, issue };
  }

  let ship;
  try {
    ship = JSON.parse(readFileSync(shipPath, 'utf8'));
  } catch (err) {
    finalizar(config, number, {
      outcome: 'failed',
      log: `ship.json no es JSON válido: ${err.message}`,
    });
    commentIssue(config, number, `ship.json no es JSON válido: ${err.message}`);
    return { result: { outcome: 'failed' }, issue };
  }

  const reviewers = resolveReviewers(config, { base: config.base }).map((r) => r.mention);
  const problemas = validateShip(ship, { number, reviewers });
  if (problemas.length) {
    finalizar(config, number, { outcome: 'failed', log: problemas.join('\n') });
    commentIssue(config, number, `ship.json no es válido:\n- ${problemas.join('\n- ')}`);
    return { result: { outcome: 'failed' }, issue };
  }

  let pr;
  try {
    pr = openPr(config, issue, ship, { worktreeDir: result.worktreeDir, force });
  } catch (err) {
    finalizar(config, number, { outcome: 'failed', log: err.message });
    commentIssue(config, number, `No se pudo publicar la PR: ${err.message}`);
    return { result: { outcome: 'failed' }, issue };
  }

  // Éxito: borra el worktree local, conserva el directorio de ejecución.
  removeWorktree(result.worktreeDir);

  finalizar(config, number, { outcome: 'review' });
  const body = `PR publicada: ${pr.url}`;
  commentIssue(config, number, body);
  return { result: { outcome: 'review', pr }, issue };
}
