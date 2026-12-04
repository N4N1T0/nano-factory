// Preflight: comprueba que la factory puede funcionar y lo presenta.

import {
  branchExists,
  getLogin,
  isCollaborator,
  listLabels,
  readBaseFile,
  repoInfo,
  userExists,
} from './github.js';
import { harness as adapterFor, agentDir } from './harnesses/index.js';
import { GITATTRIBUTES_CONTENIDO } from './init.js';
import { resolveReviewers } from './pr.js';

const GITATTRIBUTES_REGLA = GITATTRIBUTES_CONTENIDO.trim();

export function preflight(config) {
  const checks = [];
  const repo = config.repo;
  const base = config.base;

  // Un harness sin verificar funciona, pero su comportamiento no está probado: se avisa.
  if (adapterFor(config.harness)?.verified === false) {
    checks.push({
      status: 'warn',
      text: `harness ${config.harness} sin verificar: su comportamiento no está probado`,
    });
  }

  run(
    checks,
    () => ({ status: 'ok', text: `gh autenticado como ${getLogin()}` }),
    (err) => `gh no disponible: ${err.message}`,
  );

  run(
    checks,
    () => {
      const info = repoInfo(repo);
      return info.permissions?.push
        ? { status: 'ok', text: `acceso y permiso de push a ${repo}` }
        : { status: 'fail', text: `sin permiso de push a ${repo}` };
    },
    (err) => `sin acceso a ${repo}: ${err.message}`,
  );

  run(
    checks,
    () =>
      branchExists(repo, base)
        ? { status: 'ok', text: `la rama base ${base} existe` }
        : { status: 'fail', text: `la rama base ${base} no existe` },
    (err) => `no se pudo comprobar la rama base: ${err.message}`,
  );

  run(
    checks,
    () => {
      const missing = missingLabelNames(config);
      return missing.length === 0
        ? { status: 'ok', text: 'labels configurados' }
        : {
            status: 'warn',
            text: `faltan labels: ${missing.join(', ')} (ejecuta \`factory labels\`)`,
          };
    },
    () => ({ status: 'warn', text: 'no se pudieron comprobar los labels' }),
  );

  run(
    checks,
    () =>
      readBaseFile(repo, config.pr.template, base) !== null
        ? { status: 'ok', text: `plantilla de PR en la rama base (${config.pr.template})` }
        : {
            status: 'fail',
            text: `falta la plantilla de PR ${config.pr.template} en la rama base`,
          },
    (err) => `no se pudo comprobar la plantilla de PR: ${err.message}`,
  );

  // Sin la regla en la base, los worktrees no la ven y el fin de línea no queda fijado.
  run(
    checks,
    () => {
      const contenido = readBaseFile(repo, '.gitattributes', base);
      if (contenido === null) {
        return {
          status: 'fail',
          text: `falta .gitattributes en la rama base (ejecuta \`factory init\` y haz commit de .gitattributes en ${base})`,
        };
      }
      return tieneReglaEol(contenido)
        ? { status: 'ok', text: '.gitattributes en la rama base fija eol=lf y text=auto' }
        : {
            status: 'fail',
            text: `.gitattributes en la rama base no fija eol=lf y text=auto: añade al principio del fichero \`${GITATTRIBUTES_REGLA}\` (al final, la regla \`*\` anularía los binary; factory init no lo sobrescribe si ya existe) y haz commit de .gitattributes en ${base}`,
          };
    },
    (err) => `no se pudo comprobar .gitattributes: ${err.message}`,
  );

  const dir = agentDir(config.harness);
  if (dir) {
    run(
      checks,
      () => {
        const agents = [
          ...new Set(config.pipeline.steps.filter((s) => s.type === 'agent').map((s) => s.agent)),
        ];
        const missing = agents.filter((a) => readBaseFile(repo, `${dir}/${a}.md`, base) === null);
        return missing.length === 0
          ? { status: 'ok', text: `agentes en la rama base (${agents.length})` }
          : {
              status: 'fail',
              text: `faltan agentes en la rama base: ${missing
                .map((a) => `${dir}/${a}.md`)
                .join(', ')}`,
            };
      },
      (err) => `no se pudieron comprobar los agentes: ${err.message}`,
    );
  }

  let reviewers = [];
  try {
    reviewers = resolveReviewers(config, { base });
  } catch (err) {
    checks.push({ status: 'warn', text: `no se pudieron resolver las menciones: ${err.message}` });
  }
  for (const r of reviewers) checks.push(mentionCheck(repo, r));

  return { checks, reviewers, ok: !checks.some((c) => c.status === 'fail') };
}

function run(checks, fn, onError) {
  try {
    checks.push(fn());
  } catch (err) {
    const e = onError ? onError(err) : err.message;
    checks.push(typeof e === 'string' ? { status: 'fail', text: e } : e);
  }
}

// Busca una regla `* ... text=auto ... eol=lf` (la que escribe init) entre las líneas útiles.
function tieneReglaEol(texto) {
  return texto
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter((linea) => linea && !linea.startsWith('#'))
    .some((linea) => {
      const [patron, ...atributos] = linea.split(/\s+/);
      return patron === '*' && atributos.includes('text=auto') && atributos.includes('eol=lf');
    });
}

function missingLabelNames(config) {
  const have = new Set(listLabels(config.repo).map((l) => l.name.toLowerCase()));
  return Object.values(config.labels).filter((name) => !have.has(name.toLowerCase()));
}

function mentionCheck(repo, r) {
  const login = r.mention.slice(1);
  try {
    if (!userExists(login)) {
      return { status: 'warn', text: `${r.mention}: no es un usuario (¿app o bot?)` };
    }
    if (!isCollaborator(repo, login)) {
      return { status: 'warn', text: `${r.mention}: no es colaborador de ${repo}` };
    }
    return { status: 'ok', text: `${r.mention}: usuario y colaborador` };
  } catch (err) {
    return { status: 'warn', text: `${r.mention}: no se pudo comprobar (${err.message})` };
  }
}

export function printChecks(checks, out = console.log) {
  out('Preflight:');
  for (const c of checks) out(`  ${mark(c.status)} ${c.text}`);
  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  const parts = fails === 0 ? ['sin fallos'] : [`${fails} fallo${s(fails)}`];
  if (warns) parts.push(`${warns} aviso${s(warns)}`);
  out(`Resultado: ${parts.join(', ')}.`);
}

function mark(status) {
  return status === 'ok' ? '✓' : status === 'fail' ? '✗' : '⚠';
}

function s(n) {
  return n === 1 ? '' : 's';
}
