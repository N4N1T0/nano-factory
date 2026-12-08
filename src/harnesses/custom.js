// Custom harness adapter (unverified).
// The user writes the command in `harness_command` of factory.yaml. It runs in the
// system shell, so its portability is the user's responsibility.
// Placeholders: {agent} (agent name) and {prompt_file} (path of context.md).
// Each value is substituted inside double quotes: do not add quotes in the template.

import { NO_USAGE } from '../usage.js';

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

  // The output of a user command has no known format: every attempt reports nulls (§7.1).
  usage(_stdout) {
    return NO_USAGE;
  },
};

// Returns the problem with a command template, or null if it is valid.
export function templateProblem(template) {
  if (typeof template !== 'string' || !template.trim()) {
    return 'harness custom needs a command template (`harness_command`) with {prompt_file}';
  }
  if (!template.includes(PROMPT_PLACEHOLDER)) {
    return `the command template must contain ${PROMPT_PLACEHOLDER}: ${template}`;
  }
  return null;
}

// On POSIX the shell expands $, backticks and \ inside double quotes: they are escaped.
// On Windows the shell is cmd.exe; its escaping rules do not apply here, so the value is
// only wrapped in quotes (a path with " or % is not substituted correctly).
function fill(template, valores) {
  const entre = (v) =>
    process.platform === 'win32' ? `"${v}"` : `"${String(v).replace(/["\\$`]/g, '\\$&')}"`;
  return template.replace(/\{(agent|prompt_file)\}/g, (_, clave) => entre(valores[clave]));
}
