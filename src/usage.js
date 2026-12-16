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

export function usagePath(execDir) {
  return join(execDir, 'usage.jsonl');
}

export function appendUsage(execDir, record) {
  appendFileSync(usagePath(execDir), `${JSON.stringify(record)}\n`);
}

// Records of one execution (or retro) directory. Unparseable lines (an append cut short by a
// crash) are skipped.
export function readUsageFile(dir) {
  const file = usagePath(dir);
  if (!existsSync(file)) return [];
  const records = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {}
  }
  return records;
}

const subdirs = (dir) => (existsSync(dir) ? readdirSync(dir) : []).map((name) => join(dir, name));

// <workdir>/executions/<N>/<execution>/ and <workdir>/retros/<timestamp>/.
export const executionDirs = (workdir) => subdirs(join(workdir, 'executions')).flatMap(subdirs);
export const retroDirs = (workdir) => subdirs(join(workdir, 'retros'));

// Every record under <workdir>/executions/<N>/<execution>/ and <workdir>/retros/<timestamp>/.
export function readUsage(workdir) {
  return [...executionDirs(workdir), ...retroDirs(workdir)].flatMap(readUsageFile);
}

const SUMMED = [
  'duration_ms',
  'num_turns',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_creation_tokens',
  'cost_usd',
  'permission_denials',
];

const VERDICTS = ['pass', 'fail', 'needs_info'];

// A record without a verdict is not counted; any verdict outside VERDICTS counts as other.
function countVerdicts(records) {
  const counts = { pass: 0, fail: 0, needs_info: 0, other: 0 };
  for (const { verdict } of records) {
    if (typeof verdict !== 'string' || !verdict) continue;
    counts[VERDICTS.includes(verdict) ? verdict : 'other']++;
  }
  return counts;
}

// A sum stays null until some record reports the field, so unreported never becomes 0.
function total(records) {
  const t = {
    attempts: records.length,
    verdicts: countVerdicts(records),
    loop_backs: records.filter((r) => r.loop_back).length,
    timeouts: records.filter((r) => r.timed_out === true).length,
  };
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

// An attempt loops back when the next attempt of its execution has a higher iteration.
function markLoopBacks(records) {
  return records.map((r, i) => {
    const next = records[i + 1];
    const same = next && next.issue === r.issue && next.execution === r.execution;
    return { ...r, loop_back: Boolean(same && (next.iteration ?? 0) > (r.iteration ?? 0)) };
  });
}

// Totals by agent (commands under "(command)"), by step and overall, and the issues whose
// loop-backs reached `maxIterations`. Records must be in file order, as readUsage returns them.
export function summarise(records, maxIterations) {
  const marked = markLoopBacks(records);
  // A retro belongs to no issue.
  const exhausted = marked
    .filter((r) => r.issue !== null && (r.iteration ?? 0) >= maxIterations)
    .map((r) => r.issue);
  return {
    byAgent: groupBy(marked, (r) => r.agent || '(command)'),
    byStep: groupBy(marked, (r) => r.step),
    total: total(marked),
    maxIterations,
    maxIterationsReached: [...new Set(exhausted)].sort((a, b) => a - b),
  };
}

const NA = 'not available';
const COLUMNS = [
  ['attempts', (t) => String(t.attempts)],
  ['duration', (t) => (t.duration_ms === null ? NA : `${(t.duration_ms / 1000).toFixed(1)}s`)],
  ['turns', (t) => t.num_turns],
  ['input tokens', (t) => t.input_tokens],
  ['output tokens', (t) => t.output_tokens],
  ['cache read tokens', (t) => t.cache_read_tokens],
  ['cache write tokens', (t) => t.cache_creation_tokens],
  ['estimated cost (USD)', (t) => (t.cost_usd === null ? NA : `$${t.cost_usd.toFixed(4)}`)],
  ['pass', (t) => t.verdicts.pass],
  ['fail', (t) => t.verdicts.fail],
  ['needs_info', (t) => t.verdicts.needs_info],
  ['other verdicts', (t) => t.verdicts.other],
  ['loop-backs', (t) => t.loop_backs],
  ['timeouts', (t) => t.timeouts],
  ['permission denials', (t) => t.permission_denials],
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
    `Reached max_iterations (${summary.maxIterations}): ${
      summary.maxIterationsReached.map((n) => `#${n}`).join(', ') || 'none'
    }`,
    '',
    ...(summary.logs?.length
      ? [
          'Logs:',
          ...summary.logs.map((l) => `  #${l.issue}  ${l.exists ? l.path : `${l.path} (missing)`}`),
          '',
        ]
      : []),
    'Cost is an estimate reported by the harness, not a bill.',
  ].join('\n');
}
