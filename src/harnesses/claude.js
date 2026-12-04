// Adaptador del harness Claude Code.
// Comandos y formateo de salida (stream-json → texto). Ver docs/handoff-diseno.md §7.1.

import { existsSync, readFileSync } from 'node:fs';

// Herramientas permitidas en permissions.allow del fichero de permisos del worktree.
// Se pasan a claude por --allowedTools: no dependen de que el workspace sea de confianza
// (una carpeta no confiada hace que Claude ignore su .claude/settings.json).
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

  // Devuelve { cmd, args, stdin } para lanzar el agente con spawn (sin shell).
  // El prompt se lee desde promptFile (context.md) y se envía por stdin a `claude -p`.
  // `--permission-prompts none` garantiza que una ejecución desatendida nunca
  // quede esperando una aprobación de herramienta (§7.1).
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

  // Convierte una línea de salida de claude en texto legible, o devuelve null para
  // ocultarla. Lista blanca: todo evento no listado (init, hook_*, rate_limit_event,
  // thinking, tool_use…) se oculta. El texto final del agente sale como `assistant`;
  // el `result` de éxito repite ese texto, así que no se muestra (A7).
  // Una línea que no es JSON se muestra tal cual, salvo que empiece por `{`: es un
  // fragmento de JSON partido, no texto del agente. Ver docs/handoff-diseno.md §7.
  formatLine(line) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return line.trimStart().startsWith('{') ? null : line;
    }
    if (!event || typeof event !== 'object') return line;
    if (event.type === 'assistant') {
      const text = (event.message?.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('');
      return text ? `  ${text}` : null;
    }
    if (event.type === 'result') {
      if (event.subtype === 'success' && !event.is_error) return null;
      const detail = event.result ? `: ${event.result}` : '';
      return `  → fallo del agente (${event.subtype ?? 'sin subtipo'})${detail}`;
    }
    if (event.type === 'system' && event.subtype === 'permission_denied') {
      return `  [permiso denegado] ${event.message ?? ''}`;
    }
    return null;
  },
};
