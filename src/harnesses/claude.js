// Adaptador del harness Claude Code.
// Comandos y formateo de salida (stream-json → texto). Ver docs/handoff-diseno.md §7.1.

export const claude = {
  supports: true,
  dirs: { agents: '.claude/agents', skills: '.claude/skills' },
  permissions: '.claude/settings.json',

  // Devuelve { cmd, args } para lanzar el agente con spawn (sin shell).
  // El prompt se lee por Node desde context.md (FACTORY_PROMPT_FILE).
  command({ agentName }) {
    return {
      cmd: 'claude',
      args: ['-p', '--verbose', '--output-format', 'stream-json', '--agent', agentName],
    };
  },

  // Convierte una línea de salida de claude en texto legible.
  formatLine(line) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'result' && event.subtype === 'success') {
        return `  → ${event.result ?? ''}`;
      }
      if (event.type === 'assistant' && event.message) {
        const parts = [];
        for (const c of event.message.content ?? []) {
          if (c.type === 'text') parts.push(c.text);
        }
        if (parts.length) return `  ${parts.join('')}`;
      }
      if (event.type === 'system' && event.subtype === 'permission_denied') {
        return `  [permiso denegado] ${event.message ?? ''}`;
      }
    } catch {
      // no es JSON, devolver tal cual
    }
    return line;
  },
};
