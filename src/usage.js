// Usage records: one JSON line per attempt of a step, appended to usage.jsonl in the
// execution directory. Format in docs/handoff-diseno.md §2 (Usage) and §5.
// Fields the harness did not report are null, never 0.

import { appendFileSync } from 'node:fs';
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
