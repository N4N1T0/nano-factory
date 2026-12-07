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

// Igual que ghJson, pero un 404 devuelve { ok: false, notFound: true } en vez de lanzar.
export function ghTry(args, opts) {
  try {
    return { ok: true, data: ghJson(args, opts) };
  } catch (err) {
    if (err instanceof GhError && /404/.test(err.stderr)) return { ok: false, notFound: true };
    throw err;
  }
}

const ISSUE_FIELDS = 'number,title,body,state,labels,comments,url';

export function getIssue(repo, number) {
  return ghJson(['issue', 'view', String(number), '-R', repo, '--json', ISSUE_FIELDS]);
}

export function getLogin() {
  return ghJson(['api', 'user']).login;
}

export function repoInfo(repo) {
  return ghJson(['api', `repos/${repo}`]);
}

export function branchExists(repo, base) {
  return ghTry(['api', `repos/${repo}/branches/${base}`]).ok;
}

export function listLabels(repo) {
  return ghJson(['api', `repos/${repo}/labels?per_page=100`]);
}

export function createLabel(repo, name, color, description) {
  gh(['label', 'create', name, '--repo', repo, '--color', color, '--description', description]);
}

// Contenido de un archivo en una rama (base64 decodificado), o null si no existe.
export function readBaseFile(repo, path, ref) {
  const r = ghTry(['api', `repos/${repo}/contents/${path}?ref=${ref}`]);
  if (!r.ok || Array.isArray(r.data)) return null;
  if (r.data.encoding === 'base64') return Buffer.from(r.data.content, 'base64').toString('utf8');
  return typeof r.data.content === 'string' ? r.data.content : null;
}

// Lista de entradas de un directorio en una rama, o [] si no existe.
export function listDir(repo, dir, ref) {
  const r = ghTry(['api', `repos/${repo}/contents/${dir}?ref=${ref}`]);
  return r.ok && Array.isArray(r.data) ? r.data : [];
}

export function userExists(login) {
  return ghTry(['api', `users/${login}`]).ok;
}

export function isCollaborator(repo, login) {
  try {
    gh(['api', `repos/${repo}/collaborators/${login}`]);
    return true;
  } catch (err) {
    if (err instanceof GhError && /404/.test(err.stderr)) return false;
    throw err;
  }
}

// Lista los issues abiertos con un label dado.
export function listByLabel(config, labelName) {
  const out = gh([
    'issue',
    'list',
    '--repo',
    config.repo,
    '--label',
    labelName,
    '--json',
    'number,title,body',
  ]);
  if (!out.trim()) return [];
  try {
    return JSON.parse(out);
  } catch {
    return [];
  }
}

// Lista los issues abiertos con el label `factory-ready` (o el label configurado).
export function listReady(config) {
  return listByLabel(config, config.labels.ready);
}

// ¿Tiene permiso de escritura quien puso el label `labelName` en el issue?
// Busca el último evento `labeled` con ese label y comprueba si el actor
// es colaborador del repo (implica al menos lectura; se acepta como "puede marcar ready").
export function labelActorCanWrite(repo, number, labelName) {
  const events = ghJson(['api', `repos/${repo}/issues/${number}/events`]);
  if (!Array.isArray(events)) return false;

  const labeled = events
    .filter((e) => e.event === 'labeled' && e.label?.name === labelName)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  if (labeled.length === 0) return false;

  const actor = labeled[0].actor?.login;
  if (!actor) return false;

  try {
    gh(['api', `repos/${repo}/collaborators/${actor}`]);
    return true;
  } catch (err) {
    if (err instanceof GhError && /404/.test(err.stderr)) return false;
    throw err;
  }
}

// Quita y pone labels de un issue en una sola llamada. gh tolera quitar labels que el issue no tiene.
export function transicion(config, number, { quitar = [], poner = [] }) {
  const args = ['issue', 'edit', String(number), '--repo', config.repo];
  for (const l of quitar) args.push('--remove-label', l);
  for (const l of poner) args.push('--add-label', l);
  gh(args);
}
