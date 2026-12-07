// `codex` and `custom` adapters (unverified): same contract as `claude`,
// seen from the `factory` process (tests/README.md).

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { BASE_CONFIG, estaVivo, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';

const FAKE_CUSTOM = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'custom-agent.mjs');
const FAKE_HIJO = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'child-slow.mjs');

// A single agent step `build`, with its agent in the codex folder.
const CODEX_FILES = {
  '.codex/agents/build.md': 'AGENT build\n',
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

function lee(sb, filePath) {
  return readFileSync(join(sb.repo, filePath), 'utf8');
}

function issueLabels(sb, number) {
  return (sb.ghState().issues?.[number]?.labels ?? []).map((l) => l.name);
}

// Directory of the issue's only execution.
function execDirOf(sb, number) {
  const base = join(sb.repo, '.factory/work', 'executions', String(number));
  const [stamp] = readdirSync(base);
  return join(base, stamp);
}

// --- init -----------------------------------------------------------------

test('init --harness codex creates the agents in .codex/agents and warns that it is not verified', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const r = sb.run([
    'init',
    '--harness',
    'codex',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /codex.*not verified/);

  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.harness, 'codex');
  assert.match(lee(sb, '.codex/agents/triage.md'), /name: triage/);
  assert.equal(
    existsSync(join(sb.repo, '.claude')),
    false,
    'codex does not generate Claude permissions',
  );
});

test('init --harness custom stores the command template in factory.yaml', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const template = 'my-agent --agent {agent} --prompt {prompt_file}';
  const r = sb.run([
    'init',
    '--harness',
    'custom',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
    '--command',
    template,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /custom.*not verified/);
  const cfg = parse(lee(sb, 'factory.yaml'));
  assert.equal(cfg.harness, 'custom');
  assert.equal(cfg.harness_command, template);
});

test('init --harness custom rejects a template without {prompt_file}', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const r = sb.run([
    'init',
    '--harness',
    'custom',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
    '--command',
    'my-agent {agent}',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\{prompt_file\}/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

test('init --harness custom without a template fails instead of writing an incomplete configuration', (t) => {
  const sb = sandbox(t, { config: null, issues: {} });
  const r = sb.run([
    'init',
    '--harness',
    'custom',
    '--repo',
    'acme/widgets',
    '--setup',
    '',
    '--gates',
    '',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /command template/);
  assert.equal(existsSync(join(sb.repo, 'factory.yaml')), false);
});

// --- config ---------------------------------------------------------------

test('factory rejects custom harness without harness_command', (t) => {
  const sb = sandbox(t, { config: { ...BASE_CONFIG, harness: 'custom' }, issues: {} });
  const r = sb.run(['labels', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /harness_command/);
});

test('factory rejects harness_command with a harness other than custom', (t) => {
  const sb = sandbox(t, {
    config: { ...BASE_CONFIG, harness: 'claude', harness_command: 'x {prompt_file}' },
    issues: {},
  });
  const r = sb.run(['labels', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /harness_command.*only.*custom/);
});

test('a custom agent that exceeds the timeout ends the step as a failure and does not block', (t) => {
  // The child records its PID, writes a marker at 4 s and stays alive for 30 s. The timeout is ~1.2 s:
  // the factory must kill the child. Then there is no marker and the child is dead.
  // If the factory waited for the child, the marker would appear; if it left it alive without waiting,
  // the child would still be alive. The margin (4 s versus 1.2 s) absorbs latency under load.
  // The total time is not measured: it depends on machine load, the behaviour does not.
  const sb = sandbox(t, {
    config: {
      ...BASE_CONFIG,
      harness: 'custom',
      harness_command: `node "${FAKE_HIJO}" {agent} {prompt_file}`,
      pipeline: { steps: [{ name: 'build', agent: 'build', timeout_minutes: 0.02 }] },
    },
    issues: { 7: { title: 'T', body: 'B' } },
    files: { '.factory/pr-template.md': TEMPLATE, '.gitattributes': GITATTRIBUTES },
  });
  const marker = join(sb.dir, 'child-still-alive.txt');
  const pidFile = join(sb.dir, 'pid-child.txt');
  sb.env.MARKER_CHILD = marker;
  sb.env.CHILD_PID = pidFile;
  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.equal(existsSync(marker), false, 'the child must not write after the timeout');
  // If the child managed to record its PID, it must be dead. With no file, the factory killed it first.
  const childPid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
  assert.equal(estaVivo(childPid), false, 'the child must not stay alive after the timeout');
});

// --- dry-run and preflight --------------------------------------------------

test('dry-run warns that the codex harness is not verified', (t) => {
  const sb = sandbox(t, {
    config: { ...BASE_CONFIG, harness: 'codex' },
    issues: { 7: { title: 'T', body: 'B' } },
    files: CODEX_FILES,
  });
  const r = sb.run(['7', '--dry-run']);
  assert.match(r.stdout, /codex.*not verified/);
  assert.match(r.stdout, /⚠/);
});

test('dry-run does not warn about an unverified harness with claude', (t) => {
  const sb = sandbox(t, {
    config: { ...BASE_CONFIG, harness: 'claude' },
    issues: { 7: { title: 'T', body: 'B' } },
    files: {
      '.claude/agents/build.md': 'x\n',
      '.factory/pr-template.md': TEMPLATE,
      '.gitattributes': GITATTRIBUTES,
    },
  });
  const r = sb.run(['7', '--dry-run']);
  assert.doesNotMatch(r.stdout, /not verified/);
});

// --- step execution ---------------------------------------------------

test('codex receives the agent and the prompt concatenated on stdin and calls `codex exec -`', (t) => {
  const sb = sandbox(t, {
    config: {
      ...BASE_CONFIG,
      harness: 'codex',
      pipeline: { steps: [{ name: 'build', agent: 'build' }] },
    },
    issues: { 7: { title: 'Issue title', body: 'Body' } },
    files: CODEX_FILES,
  });
  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const calls = sb.codexCalls();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['exec', '-']);
  const { stdin } = calls[0];
  assert.ok(stdin.startsWith('AGENT build'), 'the agent comes first');
  assert.match(stdin, /Issue title/, 'the prompt (context.md) comes after');
  assert.ok(stdin.indexOf('AGENT build') < stdin.indexOf('Issue title'));
});

test('custom runs the template through the shell, replaces {agent} and {prompt_file} and shows the output unformatted', (t) => {
  const template = `node "${FAKE_CUSTOM}" {agent} {prompt_file}`;
  const sb = sandbox(t, {
    config: {
      ...BASE_CONFIG,
      harness: 'custom',
      harness_command: template,
      pipeline: { steps: [{ name: 'build', agent: 'build' }] },
    },
    issues: { 7: { title: 'T', body: 'B' } },
    files: { '.factory/pr-template.md': TEMPLATE, '.gitattributes': GITATTRIBUTES },
  });
  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  // No formatter: the line arrives as is, with the step prefix.
  assert.match(r.stdout, /#7 \[build\] custom: build .*context\.md/);
  assert.ok(existsSync(join(execDirOf(sb, 7), 'build.json')));
});
