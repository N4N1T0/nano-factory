// Pipeline artifact contract (handoff §5): context.md, <step>.json, ship.json and diff.patch.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, snapshotTree } from './git.js';
import { say } from './log.js';

// The diff the `pr: true` step drafts from. It stays out of context.md: the agent reads the file.
const DIFF_FILE = 'diff.patch';

// Writes the diff of the worktree (uncommitted and untracked files included) against `ref`.
// Returns false if there is no diff to publish: it is empty or git could not produce it.
// Throws if the worktree cannot be snapshotted.
export function writeDiff(execDir, dir, ref) {
  const file = join(execDir, DIFF_FILE);
  // --output: git writes the file itself, so a large diff does not hit the spawn buffer.
  const args = ['diff', '--no-color', '--no-ext-diff', `--output=${file}`, ref, snapshotTree(dir)];
  return git(args, { cwd: dir }).code === 0 && statSync(file).size > 0;
}

// Directories (stream/ with the raw dump) are not artifacts and are not part of the context.
function previousArtifacts(execDir) {
  return readdirSync(execDir)
    .filter(
      (name) =>
        name !== 'context.md' && name !== DIFF_FILE && statSync(join(execDir, name)).isFile(),
    )
    .map((name) => ({ name, content: readFileSync(join(execDir, name), 'utf8') }));
}

export function writeContext(execDir, issue, step, base, prBlock) {
  const lines = [
    `# Context of step \`${step.name}\``,
    '',
    `Artifacts directory: ${execDir}`,
    '',
    '## Repository',
    `- base: ${base}`,
    `- reference point for the diff: origin/${base}`,
    '',
    `## Issue #${issue.number}`,
    issue.title || '',
    '',
    issue.body || '',
  ];
  if (issue.comments?.length) {
    lines.push('', '## Comments');
    for (const c of issue.comments) lines.push(`- ${c.body ?? ''}`);
  }
  const previous = previousArtifacts(execDir);
  if (previous.length) {
    lines.push('', '## Previous artifacts');
    for (const a of previous) lines.push(`### ${a.name}`, a.content);
  }
  if (prBlock) {
    lines.push(
      '',
      '## PR delivery',
      `- issue: #${prBlock.issue}`,
      `- branch: ${prBlock.branch}`,
      `- base: ${prBlock.base}`,
      `- template: ${prBlock.template}`,
      `- diff: ${join(execDir, DIFF_FILE)}`,
      `- draft: ${prBlock.draft}`,
      `- mentions: ${prBlock.reviewers.join(', ') || '(none)'}`,
    );
  }
  writeFileSync(join(execDir, 'context.md'), `${lines.join('\n')}\n`);
}

// Returns { verdict, reason?, evidence? } or null if <step>.json is missing or does not carry a valid verdict.
// `evidence` is the list of non-empty strings the agent gave; it is left out when there are none.
export function readVerdict(execDir, step) {
  const file = join(execDir, `${step}.json`);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data && typeof data.verdict === 'string') {
      const evidence = Array.isArray(data.evidence)
        ? data.evidence.filter((e) => typeof e === 'string' && e.trim()).map((e) => e.trim())
        : [];
      return {
        verdict: data.verdict,
        ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
        ...(evidence.length ? { evidence } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

// Last artifact (<step>.json) or, if it does not exist, its error log (<step>.log); null if there is neither.
export function readArtifactOrLog(execDir, step) {
  for (const ext of ['json', 'log']) {
    const file = join(execDir, `${step}.${ext}`);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return null;
}

// Returns { ship }, { ausente: path } or { invalid: message }.
export function readShip(execDir) {
  const file = join(execDir, 'ship.json');
  if (!existsSync(file)) return { ausente: file };
  try {
    return { ship: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (err) {
    return { invalid: err.message };
  }
}

function readScope(execDir, from) {
  try {
    const { files } = JSON.parse(readFileSync(join(execDir, `${from}.json`), 'utf8'));
    return Array.isArray(files) && files.length ? files : null;
  } catch {
    return null;
  }
}

function normalizePath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

function outsideScope(dir, baselineTree, files) {
  const allowed = new Set(files.map(normalizePath));
  const changed = git(
    ['diff', '--name-only', '--ignore-cr-at-eol', baselineTree, snapshotTree(dir)],
    { cwd: dir },
  ).stdout;
  return changed.split('\n').filter((f) => f && !allowed.has(f));
}

// Checks that the worktree diff only touches the `files` listed in <from>.json. If not, rewrites
// <step>.json with verdict fail and returns that verdict; null if everything is in scope (or there is no list).
export function applyScope(execDir, { step, from, dir, baselineTree, prefix, number }) {
  const files = readScope(execDir, from);
  if (!files) {
    say(number, `${prefix} warning: ${from}.json has no "files"; the diff scope is not checked`);
    return null;
  }
  const extra = outsideScope(dir, baselineTree, files);
  if (!extra.length) return null;
  const reason = `files out of scope: ${extra.join(', ')}`;
  const file = join(execDir, `${step}.json`);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...data, verdict: 'fail', reason }));
  return { verdict: 'fail', reason };
}
