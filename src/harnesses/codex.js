// Codex harness adapter (unverified).
// Codex has no native agents: the agent is its file in `.codex/agents/` and the
// command concatenates it with the prompt (context.md) and passes it through stdin to `codex exec -`.

import { readFileSync } from 'node:fs';

export const codex = {
  verified: false,
  supports: false,
  dirs: { agents: '.codex/agents', skills: null },
  permissions: null,

  command({ agentFile, promptFile }) {
    let agente;
    try {
      agente = readFileSync(agentFile, 'utf8');
    } catch {
      throw new Error(`the agent file does not exist: ${agentFile}`);
    }
    const prompt = readFileSync(promptFile, 'utf8');
    return { cmd: 'codex', args: ['exec', '-'], stdin: `${agente}\n\n${prompt}` };
  },
};
