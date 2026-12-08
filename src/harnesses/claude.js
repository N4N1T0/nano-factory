// Claude Code harness adapter.
// Commands and output formatting (stream-json → text). See docs/handoff-diseno.md §7.1.

import { existsSync, readFileSync } from 'node:fs';

// Tools allowed in permissions.allow of the worktree's permissions file.
// They are passed to claude through --allowedTools: they do not depend on the workspace
// being trusted (an untrusted folder makes Claude ignore its .claude/settings.json).
function allowedTools(permissionsFile) {
  if (!permissionsFile || !existsSync(permissionsFile)) return [];
  const allow = JSON.parse(readFileSync(permissionsFile, 'utf8'))?.permissions?.allow;
  return Array.isArray(allow) ? allow : [];
}

export const claude = {
  verified: true,
  supports: true,
  dirs: { agents: '.claude/agents', skills: '.claude/skills' },
  permissions: '.claude/settings.json',

  // Returns { cmd, args, stdin } to launch the agent with spawn (no shell).
  // The prompt is read from promptFile (context.md) and sent through stdin to `claude -p`.
  // `--permission-prompts none` guarantees that an unattended run never waits
  // for a tool approval (§7.1).
  command({ agentName, promptFile, permissionsFile }) {
    const prompt = readFileSync(promptFile, 'utf8');
    const tools = allowedTools(permissionsFile);
    return {
      cmd: 'claude',
      args: [
        '-p',
        '--verbose',
        '--output-format',
        'stream-json',
        '--agent',
        agentName,
        '--permission-prompts',
        'none',
        ...(tools.length ? ['--allowedTools', tools.join(',')] : []),
      ],
      stdin: prompt,
    };
  },

  // Usage of an attempt, read from the last `result` event of its stdout (§7.1). Returns null
  // when there is no such event (timeout, crash). The formatter ignores it: this reads the raw line.
  usage(stdout) {
    const lines = stdout.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].startsWith('{')) continue;
      let event;
      try {
        event = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (event?.type !== 'result') continue;
      const u = event.usage ?? {};
      return {
        num_turns: event.num_turns ?? null,
        input_tokens: u.input_tokens ?? null,
        output_tokens: u.output_tokens ?? null,
        cache_read_tokens: u.cache_read_input_tokens ?? null,
        cache_creation_tokens: u.cache_creation_input_tokens ?? null,
        cost_usd: event.total_cost_usd ?? null,
        permission_denials: Array.isArray(event.permission_denials)
          ? event.permission_denials.length
          : null,
      };
    }
    return null;
  },

  // Turns a line of claude output into readable text, or returns null to hide it.
  // Allow-list: every event not listed (init, hook_*, rate_limit_event, thinking,
  // tool_use…) is hidden. The agent's final text comes out as `assistant`; the success
  // `result` repeats that text, so it is not shown (A7).
  // A line that is not JSON is shown as is, unless it starts with `{`: it is a fragment
  // of split JSON, not agent text. See docs/handoff-diseno.md §7.
  formatLine(line, { verbose = true } = {}) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return line.trimStart().startsWith('{') || !verbose ? null : line;
    }
    if (!event || typeof event !== 'object') return line;
    if (event.type === 'assistant') {
      const text = (event.message?.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('');
      return text && verbose ? `  ${text}` : null;
    }
    if (event.type === 'result') {
      if (event.subtype === 'success' && !event.is_error) return null;
      const detail = event.result ? `: ${event.result}` : '';
      return `  → agent failure (${event.subtype ?? 'no subtype'})${detail}`;
    }
    if (event.type === 'system' && event.subtype === 'permission_denied') {
      return `  [permission denied] ${event.message ?? ''}`;
    }
    return null;
  },
};
