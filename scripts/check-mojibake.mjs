#!/usr/bin/env node
// Hook commit-msg: rechaza mensajes de commit con texto mal codificado (mojibake).
// Uso: node scripts/check-mojibake.mjs <fichero-del-mensaje>
// Se ignoran los comentarios de Git ("#") y la sección bajo la línea de tijeras
// (`git commit -v` añade ahí el diff, que no es el mensaje).
import { readFileSync } from 'node:fs';

// Patrones de doble codificación UTF-8 leída como cp1252/Latin-1:
//  - Ã/Â seguido de un carácter Latin-1 de continuación (ñ → "Ã±", é → "Ã©", ¿ → "Â¿");
//  - "â€" (comillas, guiones y puntos suspensivos: ’ — …);
//  - "ðŸ" (emoji de 4 bytes);
//  - U+FFFD, carácter de sustitución de un fallo de decodificación.
const MOJIBAKE = /[\u00c2\u00c3][\u0080-\u00bf]|\u00e2\u20ac|\u00f0\u0178|\ufffd/;

const file = process.argv[2];
if (!file) {
  process.stderr.write('Uso: node scripts/check-mojibake.mjs <fichero-del-mensaje>\n');
  process.exit(2);
}

let text;
try {
  text = readFileSync(file, 'utf8');
} catch {
  process.stderr.write(`commit-msg: no se puede leer el mensaje de commit: ${file}\n`);
  process.exit(2);
}

const all = text.split('\n');
const scissors = all.findIndex((line) => line.startsWith('# ---') && line.includes('>8'));
const lines = scissors === -1 ? all : all.slice(0, scissors);
const bad = lines.findIndex((line) => !line.startsWith('#') && MOJIBAKE.test(line));

if (bad !== -1) {
  process.stderr.write(
    `commit-msg: texto mal codificado (mojibake) en la línea ${bad + 1}: "${lines[bad]}"\n` +
      'Revisa las tildes. Para pasar el mensaje con tildes usa un fichero: git commit -F <fichero>.\n',
  );
  process.exit(1);
}
