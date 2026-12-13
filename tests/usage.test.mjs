import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_FILES, BASE_CONFIG, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';
import { test } from './helpers/shard.mjs';

const FAKE_CUSTOM = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'custom-agent.mjs');

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

// usage.jsonl of the first execution of an issue, parsed: one object per line.
function usageRecords(sb, number) {
  const execRoot = join(sb.repo, '.factory/work', 'executions', String(number));
  const [stamp] = existsSync(execRoot) ? readdirSync(execRoot) : [];
  if (stamp === undefined) return null;
  const file = join(execRoot, stamp, 'usage.jsonl');
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const REPORTED = {
  type: 'result',
  subtype: 'success',
  result: 'done',
  num_turns: 4,
  total_cost_usd: 0.0123,
  permission_denials: [],
  usage: {
    input_tokens: 10,
    output_tokens: 200,
    cache_read_input_tokens: 3000,
    cache_creation_input_tokens: 500,
  },
};

test('a passing agent step appends one usage record with the reported figures', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    claude: { triage: { verdict: 'pass', result: REPORTED } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const records = usageRecords(sb, 7);
  assert.equal(records.length, 1);
  const [rec] = records;
  assert.equal(rec.issue, 7);
  assert.equal(rec.step, 'triage');
  assert.equal(rec.iteration, 0);
  assert.equal(rec.harness, 'claude');
  assert.equal(rec.agent, 'triage');
  assert.equal(rec.verdict, 'pass');
  assert.equal(rec.exit_code, null);
  assert.equal(rec.num_turns, 4);
  assert.equal(rec.input_tokens, 10);
  assert.equal(rec.output_tokens, 200);
  assert.equal(rec.cache_read_tokens, 3000);
  assert.equal(rec.cache_creation_tokens, 500);
  assert.equal(rec.cost_usd, 0.0123);
  assert.equal(rec.permission_denials, 0);
  assert.equal(rec.timed_out, false);
  assert.equal(typeof rec.duration_ms, 'number');
  assert.match(rec.at, /^\d{4}-\d{2}-\d{2}T/);
});

test('a harness that reports no usage writes nulls and the step still passes', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    claude: { triage: { verdict: 'pass', result: { type: 'result', subtype: 'success' } } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] pass/);

  const [rec] = usageRecords(sb, 7);
  assert.equal(rec.verdict, 'pass');
  for (const field of [
    'num_turns',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_creation_tokens',
    'cost_usd',
    'permission_denials',
  ]) {
    assert.equal(rec[field], null, `${field} must be null, not 0`);
  }
});

test('a custom harness step writes a record with duration, verdict and null usage', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: { '.factory/pr-template.md': TEMPLATE, '.gitattributes': GITATTRIBUTES },
    config: {
      ...BASE_CONFIG,
      harness: 'custom',
      harness_command: `node "${FAKE_CUSTOM}" {agent} {prompt_file}`,
      pipeline: { steps: [{ name: 'build', agent: 'build' }] },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const [rec] = usageRecords(sb, 7);
  assert.equal(rec.harness, 'custom');
  assert.equal(rec.verdict, 'pass');
  assert.equal(typeof rec.duration_ms, 'number');
  for (const field of [
    'num_turns',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_creation_tokens',
    'cost_usd',
    'permission_denials',
  ]) {
    assert.equal(rec[field], null, `${field} must be null, not 0`);
  }
});

test('a record that cannot be written is logged with its step and file; the step still passes', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    claude: { triage: { verdict: 'pass', result: REPORTED, occupy: ['usage.jsonl'] } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] usage not recorded in .*usage\.jsonl: /);
  assert.match(r.stdout, /#7 \[triage\] pass/);
});

test('dry-run writes no usage records and creates no execution directory', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    claude: { triage: { verdict: 'pass', result: REPORTED } },
  });

  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(usageRecords(sb, 7), null);
  assert.equal(existsSync(join(sb.repo, '.factory/work', 'executions', '7')), false);
});

test('the output of an agent step does not show usage; only the end-of-issue summary shows cost', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'triage', agent: 'triage', needs_info: true }] },
    },
    claude: { triage: { verdict: 'pass', result: REPORTED, text: 'Looks clear.' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] {3}Looks clear\./);
  const stepLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [triage]'));
  assert.doesNotMatch(stepLines.join('\n'), /usage|0\.0123|cost/i);
  assert.match(r.stdout, /^#7 summary: 1 steps, 0 loop-backs, .*, \$0\.0123, no PR$/m);
});

// Records as two executions left them: one per line in each execution's usage.jsonl.
function seedUsage(sb, executions) {
  for (const [path, records] of Object.entries(executions)) {
    const dir = join(sb.repo, '.factory/work/executions', path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'usage.jsonl'), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  }
}

const rec = (fields) => ({
  harness: 'claude',
  verdict: 'pass',
  num_turns: null,
  input_tokens: null,
  output_tokens: null,
  cache_read_tokens: null,
  cache_creation_tokens: null,
  cost_usd: null,
  permission_denials: null,
  timed_out: false,
  ...fields,
});

// Cells of the row whose first cell is `name`, in the section that starts with header `title`.
function row(stdout, title, name) {
  const lines = stdout.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`${title} `));
  assert.notEqual(start, -1, `no ${title} section in:\n${stdout}`);
  const line = lines.slice(start + 1).find((l) => l.startsWith(`${name} `));
  assert.ok(line, `no ${name} row under ${title} in:\n${stdout}`);
  return line.slice(name.length).trim().split(/ {2,}/);
}

test('factory usage prints totals by agent, by step and overall across executions', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [
      rec({
        step: 'implement',
        agent: 'implement',
        duration_ms: 10000,
        input_tokens: 100,
        output_tokens: 1000,
        cache_read_tokens: 5000,
        cache_creation_tokens: 50,
        cost_usd: 0.1,
      }),
      rec({ step: 'test', agent: '', verdict: 'fail', duration_ms: 2000, exit_code: 1 }),
      rec({
        step: 'implement',
        agent: 'implement',
        iteration: 1,
        duration_ms: 5000,
        input_tokens: 20,
        output_tokens: 300,
        cache_read_tokens: 1000,
        cache_creation_tokens: 10,
        cost_usd: 0.05,
      }),
    ],
    '8/2026-12-02-10-00-00': [
      rec({
        step: 'review',
        agent: 'review',
        duration_ms: 3000,
        input_tokens: 7,
        output_tokens: 70,
        cache_read_tokens: 700,
        cache_creation_tokens: 0,
        cost_usd: 0.0123,
      }),
    ],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(row(r.stdout, 'agent', 'implement'), [
    '2',
    '15.0s',
    'not available',
    '120',
    '1300',
    '6000',
    '60',
    '$0.1500',
    '2',
    '0',
    '0',
    '0',
    '0',
    '0',
    'not available',
  ]);
  assert.deepEqual(row(r.stdout, 'agent', 'review'), [
    '1',
    '3.0s',
    'not available',
    '7',
    '70',
    '700',
    '0',
    '$0.0123',
    '1',
    '0',
    '0',
    '0',
    '0',
    '0',
    'not available',
  ]);
  assert.deepEqual(row(r.stdout, 'step', 'implement'), [
    '2',
    '15.0s',
    'not available',
    '120',
    '1300',
    '6000',
    '60',
    '$0.1500',
    '2',
    '0',
    '0',
    '0',
    '0',
    '0',
    'not available',
  ]);
  assert.deepEqual(row(r.stdout, 'total', 'all'), [
    '4',
    '20.0s',
    'not available',
    '127',
    '1370',
    '6700',
    '60',
    '$0.1623',
    '3',
    '1',
    '0',
    '0',
    '1',
    '0',
    'not available',
  ]);
  assert.match(r.stdout, /estimated cost/);
  assert.match(r.stdout, /Cost is an estimate/);
});

test('factory usage shows unreported values as "not available", never 0', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [rec({ step: 'test', agent: '', duration_ms: 2000, exit_code: 0 })],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  const NA = 'not available';
  assert.deepEqual(row(r.stdout, 'step', 'test'), [
    '1',
    '2.0s',
    'not available',
    NA,
    NA,
    NA,
    NA,
    NA,
    '1',
    '0',
    '0',
    '0',
    '0',
    '0',
    NA,
  ]);
  assert.deepEqual(row(r.stdout, 'agent', '(command)'), [
    '1',
    '2.0s',
    'not available',
    NA,
    NA,
    NA,
    NA,
    NA,
    '1',
    '0',
    '0',
    '0',
    '0',
    '0',
    NA,
  ]);
});

test('factory usage totals add only the reported figures; a record without them is not counted as 0', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [
      rec({
        step: 'implement',
        agent: 'implement',
        duration_ms: 1000,
        input_tokens: 100,
        cost_usd: 0.5,
      }),
      rec({ step: 'implement', agent: 'implement', harness: 'codex', duration_ms: 2000 }),
      rec({ step: 'review', agent: 'review', harness: 'codex', duration_ms: 500 }),
    ],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  const NA = 'not available';
  assert.deepEqual(row(r.stdout, 'agent', 'implement'), [
    '2',
    '3.0s',
    'not available',
    '100',
    NA,
    NA,
    NA,
    '$0.5000',
    '2',
    '0',
    '0',
    '0',
    '0',
    '0',
    NA,
  ]);
  assert.deepEqual(row(r.stdout, 'agent', 'review'), [
    '1',
    '0.5s',
    'not available',
    NA,
    NA,
    NA,
    NA,
    NA,
    '1',
    '0',
    '0',
    '0',
    '0',
    '0',
    NA,
  ]);
  assert.deepEqual(row(r.stdout, 'total', 'all'), [
    '3',
    '3.5s',
    'not available',
    '100',
    NA,
    NA,
    NA,
    '$0.5000',
    '3',
    '0',
    '0',
    '0',
    '0',
    '0',
    NA,
  ]);
});

test('factory usage counts loop-backs, timeouts and permission denials per step and lists issues that reached max_iterations', (t) => {
  const sb = sandbox(t, { config: { ...BASE_CONFIG, pipeline: { max_iterations: 2 } } });
  const at = (issue, execution) => (fields) => rec({ issue, execution, ...fields });
  const a = at(7, '2026-12-01-10-00-00');
  const b = at(8, '2026-12-02-10-00-00');
  const c = at(9, '2026-12-03-10-00-00');
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [
      a({ step: 'implement', agent: 'implement', iteration: 0, permission_denials: 2 }),
      a({ step: 'review', agent: 'review', iteration: 0, verdict: 'fail', permission_denials: 0 }),
      a({ step: 'implement', agent: 'implement', iteration: 1, permission_denials: 1 }),
      a({ step: 'review', agent: 'review', iteration: 1, verdict: 'fail', timed_out: true }),
      a({ step: 'implement', agent: 'implement', iteration: 2 }),
      a({ step: 'review', agent: 'review', iteration: 2, verdict: 'fail' }),
    ],
    '8/2026-12-02-10-00-00': [
      b({ step: 'implement', agent: 'implement', iteration: 0, verdict: 'fail', timed_out: true }),
    ],
    '9/2026-12-03-10-00-00': [
      c({ step: 'implement', agent: 'implement', iteration: 0 }),
      c({ step: 'review', agent: 'review', iteration: 0, verdict: 'fail' }),
      c({ step: 'implement', agent: 'implement', iteration: 1 }),
      c({ step: 'review', agent: 'review', iteration: 1 }),
    ],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  const signals = (name) => row(r.stdout, 'step', name).slice(-3);
  assert.deepEqual(signals('implement'), ['0', '1', '3']);
  assert.deepEqual(signals('review'), ['3', '1', '0']);
  assert.deepEqual(row(r.stdout, 'total', 'all').slice(-3), ['3', '2', '3']);
  assert.match(r.stdout, /Reached max_iterations \(2\): #7$/m);
});

const verdictsOf = (cells) => cells.slice(8, 12);

test('factory usage counts verdicts per agent, per step and overall; a record without a verdict is not counted', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [
      rec({
        issue: 7,
        step: 'triage',
        agent: 'triage',
        verdict: 'needs_info',
        at: '2026-12-01T10:00:00.000Z',
      }),
      rec({ issue: 7, step: 'implement', agent: 'implement', at: '2026-12-01T10:01:00.000Z' }),
      rec({ issue: 7, step: 'test', agent: '', verdict: 'fail', at: '2026-12-01T10:02:00.000Z' }),
    ],
    '8/2026-12-02-10-00-00': [
      rec({
        issue: 8,
        step: 'implement',
        agent: 'implement',
        verdict: null,
        at: '2026-12-02T10:00:00.000Z',
      }),
      rec({
        issue: 8,
        step: 'review',
        agent: 'review',
        verdict: 'skipped',
        at: '2026-12-02T10:01:00.000Z',
      }),
      rec({
        issue: 8,
        step: 'review',
        agent: 'review',
        verdict: 'fail',
        at: '2026-12-02T10:02:00.000Z',
      }),
    ],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^agent .* {2}pass {2}fail {2}needs_info {2}other verdicts {2}/m);
  assert.deepEqual(verdictsOf(row(r.stdout, 'agent', 'implement')), ['1', '0', '0', '0']);
  assert.deepEqual(verdictsOf(row(r.stdout, 'agent', 'triage')), ['0', '0', '1', '0']);
  assert.deepEqual(verdictsOf(row(r.stdout, 'agent', 'review')), ['0', '1', '0', '1']);
  assert.deepEqual(verdictsOf(row(r.stdout, 'agent', '(command)')), ['0', '1', '0', '0']);
  assert.deepEqual(verdictsOf(row(r.stdout, 'step', 'test')), ['0', '1', '0', '0']);
  assert.deepEqual(verdictsOf(row(r.stdout, 'total', 'all')), ['1', '2', '1', '1']);

  const json = JSON.parse(sb.run(['usage', '--json']).stdout);
  assert.deepEqual(json.total.verdicts, { pass: 1, fail: 2, needs_info: 1, other: 1 });
  assert.deepEqual(json.byAgent.find((a) => a.name === 'implement').verdicts, {
    pass: 1,
    fail: 0,
    needs_info: 0,
    other: 0,
  });
  assert.deepEqual(json.byStep.find((s) => s.name === 'review').verdicts, {
    pass: 0,
    fail: 1,
    needs_info: 0,
    other: 1,
  });

  const issue = sb.run(['usage', '--issue', '7']);
  assert.deepEqual(verdictsOf(row(issue.stdout, 'total', 'all')), ['1', '1', '1', '0']);
  const since = sb.run(['usage', '--since', '2026-12-02']);
  assert.deepEqual(verdictsOf(row(since.stdout, 'total', 'all')), ['0', '1', '0', '1']);
});

const turnsOf = (cells) => cells[2];

test('factory usage sums turns per agent, per step and overall; a record without num_turns is not counted as 0', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [
      rec({
        issue: 7,
        step: 'implement',
        agent: 'implement',
        num_turns: 12,
        at: '2026-12-01T10:00:00.000Z',
      }),
      rec({ issue: 7, step: 'test', agent: '', at: '2026-12-01T10:01:00.000Z' }),
      rec({
        issue: 7,
        step: 'review',
        agent: 'review',
        num_turns: 4,
        at: '2026-12-01T10:02:00.000Z',
      }),
    ],
    '8/2026-12-02-10-00-00': [
      rec({
        issue: 8,
        step: 'implement',
        agent: 'implement',
        num_turns: 30,
        at: '2026-12-02T10:00:00.000Z',
      }),
      rec({
        issue: 8,
        step: 'review',
        agent: 'review',
        harness: 'codex',
        at: '2026-12-02T10:01:00.000Z',
      }),
    ],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^agent .* {2}duration +turns +input tokens /m);
  assert.equal(turnsOf(row(r.stdout, 'agent', 'implement')), '42');
  assert.equal(turnsOf(row(r.stdout, 'agent', 'review')), '4');
  assert.equal(turnsOf(row(r.stdout, 'agent', '(command)')), 'not available');
  assert.equal(turnsOf(row(r.stdout, 'step', 'implement')), '42');
  assert.equal(turnsOf(row(r.stdout, 'step', 'test')), 'not available');
  assert.equal(turnsOf(row(r.stdout, 'total', 'all')), '46');

  const json = JSON.parse(sb.run(['usage', '--json']).stdout);
  assert.equal(json.total.num_turns, 46);
  assert.equal(json.byAgent.find((a) => a.name === 'implement').num_turns, 42);
  assert.equal(json.byAgent.find((a) => a.name === '(command)').num_turns, null);
  assert.equal(json.byStep.find((s) => s.name === 'review').num_turns, 4);

  const issue = sb.run(['usage', '--issue', '7']);
  assert.equal(turnsOf(row(issue.stdout, 'total', 'all')), '16');
  const since = sb.run(['usage', '--since', '2026-12-02']);
  assert.equal(turnsOf(row(since.stdout, 'total', 'all')), '30');
  assert.equal(turnsOf(row(since.stdout, 'agent', 'review')), 'not available');
});

test('factory usage says when no issue reached max_iterations', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, {
    '7/2026-12-01-10-00-00': [rec({ issue: 7, step: 'test', agent: '', duration_ms: 2000 })],
  });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Reached max_iterations \(3\): none/);
});

test('factory usage with no records says so', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });

  const r = sb.run(['usage']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /No usage records\./);
});

function costing(verdict, cost) {
  return { verdict, result: { ...REPORTED, total_cost_usd: cost } };
}

test('a failing step that loops back writes one record per attempt and keeps the earlier ones', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'ok', agent: 'ok' },
          { name: 'fail', agent: 'fail', on_fail: 'ok' },
        ],
      },
    },
    claude: {
      ok: { verdict: 'pass' },
      fail: [costing('fail', 0.1), costing('fail', 0.2), costing('fail', 0.3)],
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const records = usageRecords(sb, 7);
  assert.deepEqual(
    records.map((rec) => [rec.step, rec.iteration, rec.verdict]),
    [
      ['ok', 0, 'pass'],
      ['fail', 0, 'fail'],
      ['ok', 1, 'pass'],
      ['fail', 1, 'fail'],
      ['ok', 2, 'pass'],
      ['fail', 2, 'fail'],
    ],
  );
  assert.deepEqual(
    records.filter((rec) => rec.step === 'fail').map((rec) => rec.cost_usd),
    [0.1, 0.2, 0.3],
  );
});

test('a step that times out writes a record with timed_out, null tokens and cost, and its duration', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        step_timeout_minutes: 0.01,
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { hang: true, stream: [REPORTED] } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const records = usageRecords(sb, 7);
  assert.equal(records.length, 1);
  const [rec] = records;
  assert.equal(rec.step, 'triage');
  assert.equal(rec.verdict, 'fail');
  assert.equal(rec.timed_out, true);
  for (const field of [
    'num_turns',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_creation_tokens',
    'cost_usd',
  ]) {
    assert.equal(rec[field], null, `${field} must be null`);
  }
  assert.ok(rec.duration_ms >= 600, `duration_ms ${rec.duration_ms} must cover the timeout`);
});

const FILTERED = {
  '7/2026-12-01-10-00-00': [
    rec({
      issue: 7,
      step: 'implement',
      agent: 'implement',
      duration_ms: 1000,
      cost_usd: 0.1,
      at: '2026-12-01T10:00:00.000Z',
    }),
  ],
  '8/2026-12-02-10-00-00': [
    rec({
      issue: 8,
      step: 'implement',
      agent: 'implement',
      duration_ms: 2000,
      cost_usd: 0.2,
      at: '2026-12-02T10:00:00.000Z',
    }),
    rec({
      issue: 8,
      step: 'review',
      agent: 'review',
      duration_ms: 4000,
      cost_usd: 0.4,
      at: '2026-12-03T09:00:00.000Z',
    }),
  ],
};

test('factory usage --issue includes only records of that issue', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, FILTERED);

  const r = sb.run(['usage', '--issue', '7']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(row(r.stdout, 'total', 'all').slice(0, 2), ['1', '1.0s']);
  assert.doesNotMatch(r.stdout, /^review /m);
});

test('factory usage --since includes only records from that ISO date on', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, FILTERED);

  const r = sb.run(['usage', '--since', '2026-12-02']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(row(r.stdout, 'total', 'all').slice(0, 2), ['2', '6.0s']);
  assert.deepEqual(row(r.stdout, 'agent', 'implement').slice(0, 2), ['1', '2.0s']);
});

test('factory usage --issue and --since combine', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, FILTERED);

  const r = sb.run(['usage', '--issue', '8', '--since', '2026-12-03']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(row(r.stdout, 'total', 'all').slice(0, 2), ['1', '4.0s']);
});

test('factory usage --json prints the same totals as the text output', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });
  seedUsage(sb, FILTERED);

  const text = sb.run(['usage']);
  const r = sb.run(['usage', '--json']);

  assert.equal(r.code, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  // loop_backs, timeouts and permission_denials are checked by the #96 tests.
  const { loop_backs, timeouts, permission_denials, ...totals } = json.total;
  assert.deepEqual(totals, {
    attempts: 3,
    duration_ms: 7000,
    num_turns: null,
    input_tokens: null,
    output_tokens: null,
    cache_read_tokens: null,
    cache_creation_tokens: null,
    cost_usd: json.total.cost_usd,
    verdicts: { pass: 3, fail: 0, needs_info: 0, other: 0 },
  });
  assert.ok(Math.abs(json.total.cost_usd - 0.7) < 1e-9);
  assert.deepEqual(row(text.stdout, 'total', 'all'), [
    '3',
    '7.0s',
    'not available',
    'not available',
    'not available',
    'not available',
    'not available',
    '$0.7000',
    '3',
    '0',
    '0',
    '0',
    '0',
    '0',
    'not available',
  ]);
  for (const a of json.byAgent) {
    const [attempts, duration] = row(text.stdout, 'agent', a.name);
    assert.equal(Number(attempts), a.attempts);
    assert.equal(duration, `${(a.duration_ms / 1000).toFixed(1)}s`);
  }
  assert.deepEqual(
    json.byStep.map((s) => s.name),
    ['implement', 'review'],
  );
});

test('factory usage --json with no executions prints an empty summary and exits 0', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });

  const r = sb.run(['usage', '--json']);

  assert.equal(r.code, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  assert.deepEqual(json.byAgent, []);
  assert.deepEqual(json.byStep, []);
  assert.equal(json.total.attempts, 0);
});

test('factory usage rejects an --issue that is not a number and a --since that is not a date', (t) => {
  const sb = sandbox(t, { config: BASE_CONFIG });

  assert.equal(sb.run(['usage', '--issue', 'abc']).code, 1);
  assert.equal(sb.run(['usage', '--since', 'yesterday']).code, 1);
  assert.equal(sb.run(['usage', '--since']).code, 1);
});

const HARNESS_FIELDS = [
  'num_turns',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_creation_tokens',
  'cost_usd',
  'permission_denials',
];

test('a passing command step appends a record with exit code 0, an empty agent and null usage', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const records = usageRecords(sb, 7);
  assert.equal(records.length, 1);
  const [rec] = records;
  assert.equal(rec.step, 'build');
  assert.equal(rec.agent, '');
  assert.equal(rec.verdict, 'pass');
  assert.equal(rec.exit_code, 0);
  assert.equal(rec.timed_out, false);
  assert.equal(typeof rec.duration_ms, 'number');
  for (const field of HARNESS_FIELDS) assert.equal(rec[field], null, `${field} must be null`);
});

test('a failing command step appends a record with its non-zero exit code', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: [{ name: 'build', command: ['exit 3'] }] } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const [rec] = usageRecords(sb, 7);
  assert.equal(rec.step, 'build');
  assert.equal(rec.agent, '');
  assert.equal(rec.verdict, 'fail');
  assert.equal(rec.exit_code, 3);
  assert.match(rec.reason, /exited with code 3/);
  for (const field of HARNESS_FIELDS) assert.equal(rec[field], null, `${field} must be null`);
});

test('factory usage links each issue to its log file', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: [{ name: 'build', command: ['echo ok'] }] } },
  });
  assert.equal(sb.run(['7']).code, 0);

  const r = sb.run(['usage']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Logs:\n {2}#7 {2}\.factory\/logs\/issue-7\.log$/m);

  const json = JSON.parse(sb.run(['usage', '--json']).stdout);
  assert.deepEqual(json.logs, [{ issue: 7, path: '.factory/logs/issue-7.log', exists: true }]);
});
