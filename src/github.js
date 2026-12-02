// Acceso a GitHub, siempre a través del CLI `gh`.

import { spawnSync } from 'node:child_process';
import { binCommand } from './bin.js';

export class GhError extends Error {
  constructor(args, stderr, status) {
    super(`gh ${args.join(' ')} falló (código ${status}): ${stderr || 'sin salida de error'}`);
    this.name = 'GhError';
    this.args = args;
    this.stderr = stderr;
    this.status = status;
  }
}

export function gh(args, { input } = {}) {
  const { cmd, args: argv } = binCommand('gh', args);
  const r = spawnSync(cmd, argv, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    if (r.error.code === 'ENOENT') {
      throw new Error(
        'No se encuentra `gh`. Instálalo desde https://cli.github.com/ y ejecuta `gh auth login`.',
      );
    }
    throw r.error;
  }
  if (r.status !== 0) throw new GhError(args, (r.stderr || '').trim(), r.status);
  return r.stdout;
}

export function ghJson(args, opts) {
  return JSON.parse(gh(args, opts));
}

const ISSUE_FIELDS = 'number,title,body,state,labels,comments,url';

export function getIssue(repo, number) {
  return ghJson(['issue', 'view', String(number), '-R', repo, '--json', ISSUE_FIELDS]);
}
