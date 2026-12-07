// Factory labels: colors, descriptions and ensureLabels.

import { createLabel, listLabels } from './github.js';

export const LABEL_SPECS = {
  ready: { color: '0e8a16', description: 'Ready for the factory to process' },
  in_progress: { color: 'fbca04', description: 'The factory is processing it' },
  needs_info: { color: 'd93f0b', description: 'Missing information from the author' },
  review: { color: '1d76db', description: 'PR open, awaiting human review' },
  failed: { color: 'd73a4a', description: 'The factory could not process it' },
};

// The configured labels, with their color and description per role.
export function configuredLabels(config) {
  return Object.fromEntries(
    Object.entries(config.labels).map(([role, name]) => [role, { name, ...LABEL_SPECS[role] }]),
  );
}

// Creates the missing labels (case-insensitive comparison). Returns the status of each one.
export function ensureLabels(config, { dry = false } = {}) {
  const have = new Map(listLabels(config.repo).map((l) => [l.name.toLowerCase(), l]));
  return Object.entries(configuredLabels(config)).map(([role, spec]) => {
    const missing = !have.has(spec.name.toLowerCase());
    if (missing && !dry) createLabel(config.repo, spec.name, spec.color, spec.description);
    return { role, name: spec.name, missing };
  });
}

// `factory labels` command: lists what exists and creates (or would show) what is missing.
export function labelsCommand(config, { dry = false, out = console.log } = {}) {
  const labels = ensureLabels(config, { dry });
  out(`Labels (${config.repo}):`);
  for (const l of labels) {
    out(
      l.missing ? `  + ${l.name}${dry ? '  (would be created)' : '  (created)'}` : `  ✓ ${l.name}`,
    );
  }
  if (dry) out('Dry-run: nothing has been changed.');
}
