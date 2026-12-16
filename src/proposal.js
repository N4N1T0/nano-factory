// Checks on the files the retro agent proposes (handoff §5, Retro contract).

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';

const PERMISSION_KEYS = [
  'tools',
  'disallowedTools',
  'permissionMode',
  'allowed-tools',
  'hooks',
  'mcpServers',
];
const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep'];

// `.claude/` is protected for the agent even under proposed/, so it writes `dot-claude/`.
export const destination = (path) => path.replace(/^dot-/, '.');

export function throughSymlink(root, path) {
  const parts = path.split('/');
  return parts.some((_, i) =>
    lstatSync(join(root, ...parts.slice(0, i + 1)), { throwIfNoEntry: false })?.isSymbolicLink(),
  );
}

// The frontmatter block as Claude Code delimits it, and its keys; `keys` is null if unreadable.
function frontmatter(text) {
  const block = /^\uFEFF?---\s*\n([\s\S]*?)---/.exec(text)?.[1] ?? '';
  try {
    const keys = parse(block);
    return { block, keys: keys && typeof keys === 'object' ? keys : {} };
  } catch {
    return { block, keys: null };
  }
}

function readOnlyTools(tools) {
  const list = typeof tools === 'string' ? tools.split(',').map((t) => t.trim()) : tools;
  return Array.isArray(list) && list.length > 0 && list.every((t) => READ_ONLY_TOOLS.includes(t));
}

// Would writing `proposed` over `target` (which may not exist) change what it is permitted to do?
export function changesPermissions(proposed, target, { agent }) {
  const next = frontmatter(readFileSync(proposed, 'utf8'));
  const base = existsSync(target) ? frontmatter(readFileSync(target, 'utf8')) : null;
  if (!next.keys || (base && !base.keys)) return next.block !== base?.block;
  if (base) return PERMISSION_KEYS.some((k) => !isDeepStrictEqual(next.keys[k], base.keys[k]));
  return PERMISSION_KEYS.some(
    (k) => k in next.keys && !(agent && k === 'tools' && readOnlyTools(next.keys[k])),
  );
}
