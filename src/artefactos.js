// Contrato de artefactos del pipeline (handoff §5): context.md, <paso>.json y ship.json.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, snapshotTree } from './git.js';

// Los directorios (stream/ con el volcado crudo) no son artefactos y no entran en el contexto.
function artefactosPrevios(execDir) {
  return readdirSync(execDir)
    .filter((name) => name !== 'context.md' && statSync(join(execDir, name)).isFile())
    .map((name) => ({ name, content: readFileSync(join(execDir, name), 'utf8') }));
}

export function escribirContexto(execDir, issue, step, base, prBlock) {
  const lines = [
    `# Contexto del paso \`${step.name}\``,
    '',
    `Directorio de artefactos: ${execDir}`,
    '',
    '## Repositorio',
    `- base: ${base}`,
    `- punto de referencia para el diff: origin/${base}`,
    '',
    `## Issue #${issue.number}`,
    issue.title || '',
    '',
    issue.body || '',
  ];
  if (issue.comments?.length) {
    lines.push('', '## Comentarios');
    for (const c of issue.comments) lines.push(`- ${c.body ?? ''}`);
  }
  const previos = artefactosPrevios(execDir);
  if (previos.length) {
    lines.push('', '## Artefactos previos');
    for (const a of previos) lines.push(`### ${a.name}`, a.content);
  }
  if (prBlock) {
    lines.push(
      '',
      '## Entrega de la PR',
      `- issue: #${prBlock.issue}`,
      `- rama: ${prBlock.branch}`,
      `- base: ${prBlock.base}`,
      `- plantilla: ${prBlock.template}`,
      `- draft: ${prBlock.draft}`,
      `- menciones: ${prBlock.reviewers.join(', ') || '(ninguna)'}`,
    );
  }
  writeFileSync(join(execDir, 'context.md'), `${lines.join('\n')}\n`);
}

// Devuelve { verdict, reason? } o null si <paso>.json falta o no trae un veredicto válido.
export function leerVeredicto(execDir, paso) {
  const file = join(execDir, `${paso}.json`);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data && typeof data.verdict === 'string') {
      return typeof data.reason === 'string'
        ? { verdict: data.verdict, reason: data.reason }
        : { verdict: data.verdict };
    }
    return null;
  } catch {
    return null;
  }
}

// Último artefacto (<paso>.json) o, si no existe, su registro de error (<paso>.log); null si no hay ninguno.
export function leerArtefactoOLog(execDir, paso) {
  for (const ext of ['json', 'log']) {
    const file = join(execDir, `${paso}.${ext}`);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return null;
}

// Devuelve { ship }, { ausente: ruta } o { invalido: mensaje }.
export function leerShip(execDir) {
  const file = join(execDir, 'ship.json');
  if (!existsSync(file)) return { ausente: file };
  try {
    return { ship: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (err) {
    return { invalido: err.message };
  }
}

function leerAlcance(execDir, desde) {
  try {
    const { files } = JSON.parse(readFileSync(join(execDir, `${desde}.json`), 'utf8'));
    return Array.isArray(files) && files.length ? files : null;
  } catch {
    return null;
  }
}

function normalizarRuta(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

function fueraDeAlcance(dir, baselineTree, files) {
  const permitidos = new Set(files.map(normalizarRuta));
  const cambiados = git(
    ['diff', '--name-only', '--ignore-cr-at-eol', baselineTree, snapshotTree(dir)],
    { cwd: dir },
  ).stdout;
  return cambiados.split('\n').filter((f) => f && !permitidos.has(f));
}

// Comprueba que el diff del worktree solo toca `files` de <desde>.json. Si no, reescribe
// <paso>.json con verdict fail y devuelve ese veredicto; null si todo está dentro (o no hay lista).
export function aplicarAlcance(execDir, { paso, desde, dir, baselineTree, prefix }) {
  const files = leerAlcance(execDir, desde);
  if (!files) {
    process.stdout.write(
      `${prefix} aviso: ${desde}.json no trae "files"; no se comprueba el alcance del diff\n`,
    );
    return null;
  }
  const extra = fueraDeAlcance(dir, baselineTree, files);
  if (!extra.length) return null;
  const reason = `ficheros fuera del alcance: ${extra.join(', ')}`;
  const file = join(execDir, `${paso}.json`);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...data, verdict: 'fail', reason }));
  return { verdict: 'fail', reason };
}
