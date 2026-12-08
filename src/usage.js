// Usage records: one JSON line per attempt of a step, appended to usage.jsonl in the
// execution directory. Format in docs/handoff-diseno.md §2 (Usage) and §5.
// Fields the harness did not report are null, never 0.

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Harness-reported fields, all null: what a harness without usage data returns.
export const NO_USAGE = Object.freeze({
  num_turns: null,
  input_tokens: null,
  output_tokens: null,
  cache_read_tokens: null,
  cache_creation_tokens: null,
  cost_usd: null,
  permission_denials: null,
});

export function appendUsage(execDir, record) {
  appendFileSync(join(execDir, 'usage.jsonl'), `${JSON.stringify(record)}\n`);
}

// Every record under <workdir>/executions/<N>/<execution>/usage.jsonl. Unparseable lines
// (an append cut short by a crash) are skipped.
export function readUsage(workdir) {
  const root = join(workdir, 'executions');
  if (!existsSync(root)) return [];
  const records = [];
  for (const issue of readdirSync(root)) {
    for (const execution of readdirSync(join(root, issue))) {
      const file = join(root, issue, execution, 'usage.jsonl');
      if (!existsSync(file)) continue;
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          records.push(JSON.parse(line));
        } catch {}
      }
    }
  }
  return records;
}

const SUMMED = [
  'duration_ms',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_creation_tokens',
  'cost_usd',
];

// A sum stays null until some record reports the field, so unreported never becomes 0.
function total(records) {
  const t = { attempts: records.length };
  for (const f of SUMMED) {
    const values = records.map((r) => r[f]).filter((v) => typeof v === 'number');
    t[f] = values.length ? values.reduce((a, b) => a + b, 0) : null;
  }
  return t;
}

function groupBy(records, key) {
  const groups = new Map();
  for (const r of records) {
    const k = key(r);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups].map(([name, rs]) => ({ name, ...total(rs) }));
}

// Totals by agent (commands under "(command)"), by step and overall.
export function summarise(records) {
  return {
    byAgent: groupBy(records, (r) => r.agent || '(command)'),
    byStep: groupBy(records, (r) => r.step),
    total: total(records),
  };
}

const NA = 'not available';
const COLUMNS = [
  ['attempts', (t) => String(t.attempts)],
  ['duration', (t) => (t.duration_ms === null ? NA : `${(t.duration_ms / 1000).toFixed(1)}s`)],
  ['input tokens', (t) => t.input_tokens],
  ['output tokens', (t) => t.output_tokens],
  ['cache read tokens', (t) => t.cache_read_tokens],
  ['cache write tokens', (t) => t.cache_creation_tokens],
  ['estimated cost (USD)', (t) => (t.cost_usd === null ? NA : `$${t.cost_usd.toFixed(4)}`)],
];

function table(title, rows) {
  const header = [title, ...COLUMNS.map(([h]) => h)];
  const body = rows.map((t) => [
    t.name,
    ...COLUMNS.map(([, cell]) => {
      const v = cell(t);
      return v === null ? NA : String(v);
    }),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cells) =>
    cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  return [line(header), ...body.map(line)].join('\n');
}

// Text report of `summarise`.
export function formatUsage(summary) {
  if (!summary.total.attempts) return 'No usage records.';
  return [
    table('agent', summary.byAgent),
    '',
    table('step', summary.byStep),
    '',
    table('total', [{ name: 'all', ...summary.total }]),
    '',
    'Cost is an estimate reported by the harness, not a bill.',
  ].join('\n');
}
