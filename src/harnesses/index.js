// Harness adapters: static metadata. The commands and output formatting came with #6.

import { claude } from './claude.js';
import { codex } from './codex.js';
import { custom } from './custom.js';

const ADAPTERS = { claude, codex, custom };

export function harness(name) {
  return ADAPTERS[name] ?? null;
}

// Agents folder of the harness, or null if it does not use agent files.
export function agentDir(name) {
  return ADAPTERS[name]?.dirs?.agents ?? null;
}
