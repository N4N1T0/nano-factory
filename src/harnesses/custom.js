// Adaptador del harness personalizado (sin verificar).
// El comando lo escribe el usuario en `harness_command` de factory.yaml. Se ejecuta
// con la shell del sistema, así que su portabilidad es responsabilidad del usuario.
// Marcadores: {agent} (nombre del agente) y {prompt_file} (ruta de context.md).
// Cada valor se sustituye entre comillas dobles: no las pongas en la plantilla.

export const PROMPT_PLACEHOLDER = '{prompt_file}';

export const custom = {
  verified: false,
  supports: false,
  dirs: { agents: null, skills: null },
  permissions: null,

  command({ agentName, promptFile, template }) {
    return {
      cmd: fill(template, { agent: agentName, prompt_file: promptFile }),
      args: [],
      shell: true,
    };
  },
};

// Devuelve el problema de una plantilla de comando, o null si es válida.
export function plantillaProblema(template) {
  if (typeof template !== 'string' || !template.trim()) {
    return 'harness custom necesita una plantilla de comando (`harness_command`) con {prompt_file}';
  }
  if (!template.includes(PROMPT_PLACEHOLDER)) {
    return `la plantilla de comando debe contener ${PROMPT_PLACEHOLDER}: ${template}`;
  }
  return null;
}

// En POSIX la shell expande $, comillas invertidas y \ dentro de comillas dobles: se escapan.
// En Windows la shell es cmd.exe; sus reglas de escapado no se aplican aquí, así que solo se
// entrecomilla (una ruta con " o % no se sustituye bien).
function fill(template, valores) {
  const entre = (v) =>
    process.platform === 'win32' ? `"${v}"` : `"${String(v).replace(/["\\$`]/g, '\\$&')}"`;
  return template.replace(/\{(agent|prompt_file)\}/g, (_, clave) => entre(valores[clave]));
}
