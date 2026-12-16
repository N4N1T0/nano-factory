#!/usr/bin/env node
// nano-factory CLI.

import { resolve } from 'node:path';
import { runCleanup } from '../src/cleanup.js';
import { loadConfig } from '../src/config.js';
import { listDaemons, runDaemon, startDaemon, stopDaemon } from '../src/daemon.js';
import { dryRun } from '../src/dry.js';
import { init } from '../src/init.js';
import { labelsCommand } from '../src/labels.js';
import { logsFor } from '../src/log.js';
import { dryRunRetro, runRetro } from '../src/retro.js';
import { runManual } from '../src/run.js';
import { update, version } from '../src/update.js';
import { formatUsage, readUsage, summarise } from '../src/usage.js';

const USAGE = `Usage:
  factory init [--harness claude|codex|custom] [--repo owner/repo] [--setup CMD,...] [--gates CMD,...] [--command TEMPLATE] [--agents DIR] [--skills DIR] [--yes|-y] [--force]
  factory start | stop
  factory run [--limit <N>]
  factory list
  factory <number> [--force]
  factory <number> --dry-run
  factory labels [--dry-run]
  factory cleanup [--dry-run]
  factory retro [--dry-run]
  factory usage [--issue <N>] [--since <date>] [--json]
  factory update [--dry-run]
  factory --version | -v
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
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--') && argv[i + 1] !== '-y') {
        flags.add(a.slice(2));
        flagValues.set(a.slice(2), argv[++i]);
      } else {
        flags.add(a.slice(2));
      }
    } else if (a === '-y') {
      flags.add('yes');
    } else {
      positional.push(a);
    }
  }
  return { command: positional[0], rest: positional.slice(1), flags, flagValues };
}

function initMensaje(r) {
  const lines = ['factory init done. Files to commit:'];
  if (r.configFile) lines.push(`  - ${r.configFile}`);
  for (const a of r.created) lines.push(`  - ${a}`);
  for (const s of r.skills ?? []) lines.push(`  - ${s}`);
  if (r.settingsCreated) lines.push(`  - ${r.settingsPath}`);
  if (r.templateCreated) lines.push(`  - .factory/pr-template.md`);
  if (r.gitignoreModified) lines.push(`  - .gitignore`);
  if (r.gitattributesCreated) {
    lines.push(`  - .gitattributes`);
    lines.push(
      'Warning: .gitattributes does not fix files that already have CRLF in the repo. If there are any: git add --renormalize . (in a separate commit).',
    );
  }
  if (lines.length === 1) lines[0] = 'factory init done. No new files to commit.';
  if (r.sinVerificar)
    lines.push(
      `Warning: harness ${r.harness} not verified; its behaviour is not tested. Review it before relying on it.`,
    );
  if (r.differing.length)
    lines.push(
      `They differ from the template and were not touched (use --force to regenerate them): ${r.differing.join(', ')}`,
    );
  if (r.skipped.length)
    lines.push(
      `They already existed and were not touched (use --force to overwrite them): ${r.skipped.join(', ')}`,
    );
  if (r.labelsCreated.length) lines.push(`Labels created on GitHub: ${r.labelsCreated.join(', ')}`);
  if (r.labelsError)
    lines.push(`Could not create the labels (${r.labelsError}). Run \`factory labels\`.`);
  lines.push('');
  lines.push('Then run `factory start` to start the daemon.');
  return lines.join('\n');
}

async function main(argv) {
  const { command, rest, flags, flagValues } = parseArgs(argv);

  if (command === '-v' || flags.has('version')) {
    console.log(version());
    return 0;
  }

  if (!command || command === 'help' || flags.has('help')) {
    console.log(USAGE);
    return command || flags.has('help') ? 0 : 1;
  }

  if (NOT_YET.has(command)) {
    console.error(`\`factory ${command}\` is not implemented yet.`);
    return 1;
  }

  const cwd = process.cwd();

  if (command === 'start') {
    const unknown = [...flags].filter((f) => f !== 'help');
    if (unknown.length || rest.length) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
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
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    return stopDaemon({ cwd });
  }

  if (command === 'list') {
    if (flags.size || rest.length) {
      console.error(
        `Invalid arguments: ${[...rest, ...[...flags].map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    return listDaemons();
  }

  if (command === 'run') {
    const unknown = [...flags].filter((f) => !['limit', 'help'].includes(f));
    if (unknown.length || rest.length) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const limit = flagValues.get('limit');
    if (flags.has('limit') && !(/^\d+$/.test(limit ?? '') && Number(limit) >= 1)) {
      console.error(`--limit needs an integer of 1 or more.\n\n${USAGE}`);
      return 1;
    }
    const config = loadConfig(cwd);
    await runDaemon(config, { cwd, limit: flags.has('limit') ? Number(limit) : undefined });
    return 0;
  }

  if (command === 'labels') {
    const unknown = [...flags].filter((f) => f !== 'dry-run');
    if (unknown.length || rest.length) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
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
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    try {
      // Manual: works even if `cleanup.enabled` is false; uses the sub-options from factory.yaml.
      runCleanup(loadConfig(cwd), { cwd, dryRun: flags.has('dry-run'), stale: true });
      return 0;
    } catch (err) {
      console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
      return 1;
    }
  }

  if (command === 'retro') {
    const unknown = [...flags].filter((f) => f !== 'dry-run');
    if (unknown.length || rest.length || flagValues.has('dry-run')) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const config = loadConfig(cwd);
    if (flags.has('dry-run')) {
      dryRunRetro(config, { cwd });
      return 0;
    }
    return ['failed', 'blocked'].includes((await runRetro(config, { cwd })).outcome) ? 1 : 0;
  }

  if (command === 'usage') {
    const unknown = [...flags].filter((f) => !['issue', 'since', 'json'].includes(f));
    if (unknown.length || rest.length) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const issue = flagValues.get('issue');
    if (flags.has('issue') && !/^\d+$/.test(issue ?? '')) {
      console.error(`--issue needs an issue number.\n\n${USAGE}`);
      return 1;
    }
    const since = flagValues.get('since');
    if (
      flags.has('since') &&
      !(/^\d{4}-\d{2}-\d{2}/.test(since ?? '') && !Number.isNaN(Date.parse(since)))
    ) {
      console.error(`--since needs an ISO date (YYYY-MM-DD).\n\n${USAGE}`);
      return 1;
    }
    if (flags.has('json') && flagValues.has('json')) {
      console.error(`Invalid arguments: ${flagValues.get('json')}\n\n${USAGE}`);
      return 1;
    }
    try {
      const config = loadConfig(cwd);
      const workdir = resolve(cwd, config.workdir);
      const records = readUsage(workdir).filter(
        (r) =>
          (issue === undefined || Number(r.issue) === Number(issue)) &&
          (since === undefined || Date.parse(r.at) >= Date.parse(since)),
      );
      const summary = summarise(records, config.pipeline.max_iterations);
      summary.logs = logsFor(records, workdir, cwd);
      console.log(flags.has('json') ? JSON.stringify(summary, null, 2) : formatUsage(summary));
      return 0;
    } catch (err) {
      console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
      return 1;
    }
  }

  if (command === 'update') {
    const unknown = [...flags].filter((f) => f !== 'dry-run');
    if (unknown.length || rest.length) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    return update({ dry: flags.has('dry-run') });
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
          'yes',
          'force',
          'help',
        ].includes(f),
    );
    if (unknown.length || rest.length || flags.has('help')) {
      console.error(
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    try {
      const result = await init(cwd, {
        harness: flagValues.get('harness'),
        repo: flagValues.get('repo'),
        agentsDir: flagValues.get('agents'),
        skillsDir: flagValues.get('skills'),
        setup: flagValues.get('setup'),
        gates: flagValues.get('gates'),
        command: flagValues.get('command'),
        yes: flags.has('yes'),
        force: flags.has('force'),
      });
      console.log(initMensaje(result));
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
        `Invalid arguments: ${[...rest, ...unknown.map((f) => `--${f}`)].join(' ')}\n\n${USAGE}`,
      );
      return 1;
    }
    const config = loadConfig(cwd);
    if (flags.has('dry-run')) {
      return dryRun(config, number, { cwd }) ? 0 : 1;
    }
    try {
      await runManual(config, number, { force: flags.has('force') });
      console.log(`Factory for issue #${number} completed.`);
      return 0;
    } catch (err) {
      console.error(process.env.FACTORY_DEBUG ? err.stack : err.message);
      return 1;
    }
  }

  console.error(`Unknown command: ${command}\n\n${USAGE}`);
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
