// Labels de la factory: colores, descripciones y ensureLabels.

import { createLabel, listLabels } from './github.js';

export const LABEL_SPECS = {
  ready: { color: '0e8a16', description: 'Listo para que la factory lo procese' },
  in_progress: { color: 'fbca04', description: 'La factory lo está procesando' },
  needs_info: { color: 'd93f0b', description: 'Falta información del autor' },
  review: { color: '1d76db', description: 'PR abierta, pendiente de revisión humana' },
  failed: { color: 'd73a4a', description: 'La factory no pudo procesarlo' },
};

// Los labels configurados, con su color y descripción por rol.
export function configuredLabels(config) {
  return Object.fromEntries(
    Object.entries(config.labels).map(([role, name]) => [role, { name, ...LABEL_SPECS[role] }]),
  );
}

// Crea los labels que falten (comparando sin mayúsculas). Devuelve el estado de cada uno.
export function ensureLabels(config, { dry = false } = {}) {
  const have = new Map(listLabels(config.repo).map((l) => [l.name.toLowerCase(), l]));
  return Object.entries(configuredLabels(config)).map(([role, spec]) => {
    const missing = !have.has(spec.name.toLowerCase());
    if (missing && !dry) createLabel(config.repo, spec.name, spec.color, spec.description);
    return { role, name: spec.name, missing };
  });
}

// Comando `factory labels`: lista lo que hay y crea (o mostraría) lo que falta.
export function labelsCommand(config, { dry = false, out = console.log } = {}) {
  const labels = ensureLabels(config, { dry });
  out(`Labels (${config.repo}):`);
  for (const l of labels) {
    out(l.missing ? `  + ${l.name}${dry ? '  (se crearía)' : '  (creado)'}` : `  ✓ ${l.name}`);
  }
  if (dry) out('Dry-run: no se ha cambiado nada.');
}
