// Adaptador del harness Codex (sin verificar).
// Codex no tiene agentes nativos: el agente es su archivo en `.codex/agents/` y el
// comando lo concatena con el prompt (context.md) y lo pasa por stdin a `codex exec -`.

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
      throw new Error(`no existe el agente ${agentFile}`);
    }
    const prompt = readFileSync(promptFile, 'utf8');
    return { cmd: 'codex', args: ['exec', '-'], stdin: `${agente}\n\n${prompt}` };
  },
};
