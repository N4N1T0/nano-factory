#!/usr/bin/env node
// commit-msg hook: rejects commit messages with garbled text (mojibake).
// Usage: node scripts/check-mojibake.mjs <message-file>
// Git comments ("#") and the section below the scissors line are ignored
// (`git commit -v` adds the diff there, which is not part of the message).
import { readFileSync } from 'node:fs';

// Patterns of double-encoded UTF-8 read as cp1252/Latin-1:
//  - Ã/Â followed by a Latin-1 continuation character (ñ → "Ã±", é → "Ã©", ¿ → "Â¿");
//  - "â€" (quotes, dashes and ellipsis: ’ — …);
//  - "ðŸ" (4-byte emoji);
//  - U+FFFD, the replacement character of a decoding failure.
const MOJIBAKE = /[\u00c2\u00c3][\u0080-\u00bf]|\u00e2\u20ac|\u00f0\u0178|\ufffd/;

const file = process.argv[2];
if (!file) {
  process.stderr.write('Usage: node scripts/check-mojibake.mjs <message-file>\n');
  process.exit(2);
}

let text;
try {
  text = readFileSync(file, 'utf8');
} catch {
  process.stderr.write(`commit-msg: cannot read the commit message: ${file}\n`);
  process.exit(2);
}

const all = text.split('\n');
const scissors = all.findIndex((line) => line.startsWith('# ---') && line.includes('>8'));
const lines = scissors === -1 ? all : all.slice(0, scissors);
const bad = lines.findIndex((line) => !line.startsWith('#') && MOJIBAKE.test(line));

if (bad !== -1) {
  process.stderr.write(
    `commit-msg: garbled text (mojibake) on line ${bad + 1}: "${lines[bad]}"\n` +
      'Check the accents. To pass a message with accents, use a file: git commit -F <file>.\n',
  );
  process.exit(1);
}
