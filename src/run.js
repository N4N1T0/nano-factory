// Ejecución manual de un issue: `factory <número> [--force]`.
// Claim, bloqueo por PID, pipeline y finalización de labels.

import { gh, ghJson } from './github.js';
import { configuredLabels } from './labels.js';
import { acquireLock, releaseLock } from './lock.js';
import { processIssue } from './pipeline.js';

export function labelNames(config) {
  return configuredLabels(config);
}

function hasLabel(issue, name) {
  return (issue.labels || []).some((l) => l.name.toLowerCase() === name.toLowerCase());
}

// Claim: quita factory-ready (si existe) y añade factory-in-progress.
export function claimIssue(config, number) {
  const args = ['issue', 'edit', String(number), '--repo', config.repo];
  // quitar factory-ready si la tiene (se comprueba antes, pero no pasa nada por intentarlo)
  args.push('--remove-label', config.labels.ready);
  args.push('--add-label', config.labels.in_progress);
  gh(args);
}

// Añade un comentario al issue.
export function commentIssue(config, number, body) {
  gh(['issue', 'comment', String(number), '--repo', config.repo, '--body', body]);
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
    // Si --force, limpiar rama y worktree locales (el pipeline lo hace internamente, pero
    // aquí también nos aseguramos de que el claim sea limpio).
    claimIssue(config, number);

    const result = await processIssue(config, issue, { force });

    // Finalización de labels.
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

    return { result, issue };
  } finally {
    releaseLock(config.workdir, number);
  }
}
