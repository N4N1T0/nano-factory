#!/usr/bin/env node
// CLI de nano-factory.

import { limpiar } from '../src/cleanup.js';
import { loadConfig } from '../src/config.js';
import { runDaemon, startDaemon, stopDaemon } from '../src/daemon.js';
import { dryRun } from '../src/dry.js';
import { init } from '../src/init.js';
import { labelsCommand } from '../src/labels.js';
import { runManual } from '../src/run.js';

const USAGE = `Uso:
  factory init [--harness claude|codex|custom] [--repo owner/repo] [--setup CMD,...] [--gates CMD,...] [--command PLANTILLA] [--agents DIR] [--skills DIR] [--force]
  factory start | stop | run
  factory <número> [--force]
  factory <número> --dry-run
  factory labels [--dry-run]
  factory cleanup [--dry-run]
  factory help`;

const NOT_YET = new Set();

function parseArgs(argv) {
  const flags = new Set();
  const flagValues = new Map();
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags.add(a.slice(2, eq));
        flagValues.set(a.slice(2, eq), a.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags.add(a.slice(2));
        flagValues.set(a.slice(2), argv[++i]);
      } else {
        flags.add(a.slice(2));
      }
    } else {
      positional.push(a);
    }
  }
  return { command: positional[0], rest: positional.slice(1), flags, flagValues };
}

function initMensaje(r) {
  const lineas = ['factory init listo. Quieres commitear:'];
  if (r.configFile) lineas.push(`  - ${r.configFile}`);
  for (const a of r.creados) lineas.push(`  - ${a}`);
  for (const s of r.skills ?? []) lineas.push(`  - ${s}`);
  if (r.settingsCreado) lineas.push(`  - ${r.settingsRuta}`);
  if (r.templateCreado) lineas.push(`  - .factory/pr-template.md`);
  if (r.gitignoreModificado) lineas.push(`  - .gitignore`);
  if (r.gitattributesCreado) {
    lineas.push(`  - .gitattributes`);
    lineas.push(
      'Aviso: .gitattributes no corrige ficheros que ya tengan CRLF en el repo. Si los hay: git add --renormalize . (en un commit aparte).',
    );
  }
  if (lineas.length === 1) lineas[0] = 'factory init listo. No hay ficheros nuevos que commitear.';
  if (r.sinVerificar)
    lineas.push(
      `Aviso: harness ${r.harness} sin verificar; su comportamiento no está probado. Revísalo antes de confiar en él.`,
    );
  if (r.difieren.length)
    lineas.push(
      `Difieren de la plantilla y no se han tocado (usa --force para regenerarlos): ${r.difieren.join(', ')}`,
    );
  if (r.omitidos.length)
    lineas.push(
      `Ya existían y no se han tocado (usa --force para sobrescribir): ${r.omitidos.join(', ')}`,
    );
  if (r.labelsCreados.length)
    lineas.push(`Labels creados en GitHub: ${r.labelsCreados.join(', ')}`);
  if (r.labelsError)
    lineas.push(`No se pudieron crear los labels (${r.labelsError}). Ejecuta \`factory labels\`.`);
  lineas.push('');
  lineas.push('Luego ejecuta `factory start` para arrancar el daemon.');
  return lineas.join('\n');
}

async function main(argv) {
  const { command, rest, flags, flagValues } = parseArgs(argv);

  if (!command || command === 'help' || flags.has('help')) {
    console.log(USAGE);
    return command || flags.has('help') ? 0 : 1;
  }

  if (NOT_YET.has(command)) {
    console.error(`\`factory ${command}\` aún no está implementado.`);
    return 1;
  }

  const cwd = process.cwd();

  if (command === 'start') {
    const unknown = [...flags].filter((f) => f !== 'help');
    if (unknown.length || rest.length) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const config = loadConfig(cwd);
    return startDaemon(config, { cwd });
  }

  if (command === 'stop') {
    const unknown = [...flags].filter((f) => f !== 'help');
    if (unknown.length || rest.length) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    return stopDaemon({ cwd });
  }

  if (command === 'run') {
    const unknown = [...flags].filter((f) => f !== 'help');
    if (unknown.length || rest.length) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const config = loadConfig(cwd);
    await runDaemon(config, { cwd });
    return 0;
  }

  if (command === 'labels') {
    const unknown = [...flags].filter((f) => f !== 'dry-run');
    if (unknown.length || rest.length) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const config = loadConfig(cwd);
    labelsCommand(config, { dry: flags.has('dry-run') });
    return 0;
  }

  if (command === 'cleanup') {
    const unknown = [...flags].filter((f) => f !== 'dry-run');
    if (unknown.length || rest.length) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    try {
      // Manual: funciona aunque `cleanup.enabled` esté a false; usa las subopciones de factory.yaml.
      limpiar(loadConfig(cwd), { cwd, dryRun: flags.has('dry-run') });
      return 0;
    } catch (err) {
      console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
      return 1;
    }
  }

  if (command === 'init') {
    const unknown = [...flags].filter(
      (f) =>
        ![
          'harness',
          'repo',
          'agents',
          'skills',
          'setup',
          'gates',
          'command',
          'force',
          'help',
        ].includes(f),
    );
    if (unknown.length || rest.length || flags.has('help')) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    try {
      const resultado = await init(cwd, {
        harness: flagValues.get('harness'),
        repo: flagValues.get('repo'),
        agentsDir: flagValues.get('agents'),
        skillsDir: flagValues.get('skills'),
        setup: flagValues.get('setup'),
        gates: flagValues.get('gates'),
        command: flagValues.get('command'),
        force: flags.has('force'),
      });
      console.log(initMensaje(resultado));
      return 0;
    } catch (err) {
      console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
      return 1;
    }
  }

  if (/^\d+$/.test(command)) {
    const number = Number(command);
    const unknown = [...flags].filter((f) => !['dry-run', 'force'].includes(f));
    if (unknown.length || rest.length) {
      console.error(
        `Argumentos no válidos: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const config = loadConfig(cwd);
    if (flags.has('dry-run')) {
      return dryRun(config, number, { cwd }) ? 0 : 1;
    }
    try {
      await runManual(config, number, { force: flags.has('force') });
      console.log(`Factory del issue #${number} completada.`);
      return 0;
    } catch (err) {
      console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
      return 1;
    }
  }

  console.error(`Comando desconocido: ${command}\n\n${USAGE}`);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
    process.exitCode = 1;
  },
);
