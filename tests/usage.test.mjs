import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_FILES, BASE_CONFIG, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

// usage.jsonl of the first execution of an issue, parsed: one object per line.
function usageRecords(sb, number) {
  const execRoot = join(sb.repo, '.factory/work', 'executions', String(number));
  const [stamp] = existsSync(execRoot) ? readdirSync(execRoot) : [];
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

test('the user-visible output of an agent step does not show usage', (t) => {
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
  assert.doesNotMatch(r.stdout, /usage|0\.0123|cost/i);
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
