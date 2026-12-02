// Adaptador del harness Claude Code.
// Comandos y formateo de salida (stream-json → texto). Ver docs/handoff-diseno.md §7.1.

import { readFileSync } from 'node:fs';

export const claude = {
  verified: true,
  supports: true,
  dirs: { agents: '.claude/agents', skills: '.claude/skills' },
  permissions: '.claude/settings.json',

  // Devuelve { cmd, args, stdin } para lanzar el agente con spawn (sin shell).
  // El prompt se lee desde promptFile (context.md) y se envía por stdin a `claude -p`.
  // `--permission-prompts none` garantiza que una ejecución desatendida nunca
  // quede esperando una aprobación de herramienta (§7.1).
  command({ agentName, promptFile }) {
    const prompt = readFileSync(promptFile, 'utf8');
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
      ],
      stdin: prompt,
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
