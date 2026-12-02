// Adaptadores de harness: metadatos estáticos. Los comandos y el formateo
// de salida llegan con #6.

import { claude } from './claude.js';
import { codex } from './codex.js';
import { custom } from './custom.js';

const ADAPTERS = { claude, codex, custom };

export function harness(name) {
  return ADAPTERS[name] ?? null;
}

// Carpeta de agentes del harness, o null si no usa archivos de agente.
export function agentDir(name) {
  return ADAPTERS[name]?.dirs?.agents ?? null;
}
