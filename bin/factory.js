#!/usr/bin/env node
// CLI de nano-factory.

import { loadConfig } from '../src/config.js';
import { runDaemon, startDaemon, stopDaemon } from '../src/daemon.js';
import { dryRun } from '../src/dry.js';
import { labelsCommand } from '../src/labels.js';
import { runManual } from '../src/run.js';

const USAGE = `Uso:
  factory init [--harness claude] [--repo owner/repo] [--agents DIR] [--skills DIR] [--force]
  factory start | stop | run
  factory <número> [--force]
  factory <número> --dry-run
  factory labels [--dry-run]
  factory help`;

const NOT_YET = new Set(['init']);

function parseArgs(argv) {
  const flags = new Set();
  const positional = [];
  for (const a of argv) {
    if (a.startsWith('--')) flags.add(a.slice(2));
    else positional.push(a);
  }
  return { command: positional[0], rest: positional.slice(1), flags };
}

async function main(argv) {
  const { command, rest, flags } = parseArgs(argv);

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
