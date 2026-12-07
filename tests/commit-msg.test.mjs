// Documented exception to the `factory` seam (see tests/README.md): this test exercises the
// commit-msg hook script directly, because the hook is not `factory`.
// The mojibake strings are built from codes (String.fromCharCode) so that
// Biome does not normalise them when formatting.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/check-mojibake.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'commit-msg-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const c = (...codes) => String.fromCharCode(...codes);
const A_TILDE = c(0xc3); // Ã
const PLUS_MINUS = c(0xc2, 0xb1); // "±" after Ã: a doubly encoded "ñ"
const SCISSORS = '# ------------------------ >8 ------------------------';

// "aÃ±ade licencia MIT": the real corruption found in the history.
const MOJIBAKE_SUBJECT = `chore: a${A_TILDE}${PLUS_MINUS}ade MIT license`;
const MOJIBAKE_REPLACEMENT = `chore: versi${c(0xfffd)}n 0.1.1`;
const MOJIBAKE_BODY = `chore: correct\n\nThe body says ${c(0xc2, 0xbf)}qu${A_TILDE}${c(0xc2, 0xa9)}?`;
const MOJIBAKE_COMMENT = `# a${A_TILDE}${PLUS_MINUS}ade (git comment)`;
const MOJIBAKE_QUOTE = `chore: review the text ${c(0xe2, 0x20ac, 0x2122)} of the footer`; // â€™ (apostrophe)
const MOJIBAKE_EMOJI = `chore: ${c(0xf0, 0x178, 0x2dc, 0x2026)} end`; // ðŸ˜ (emoji)
const MOJIBAKE_DIFF = `+ notice ${A_TILDE}${PLUS_MINUS}ade`; // diff line below the scissors

function runHook(message, name) {
  const file = join(dir, name);
  writeFileSync(file, message, 'utf8');
  return spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
}

describe('commit-msg: rejects mojibake', () => {
  test('A1: a subject with aÃ±ade fails with a non-zero code and a message in English', () => {
    const r = runHook(`${MOJIBAKE_SUBJECT}\n`, 'a1');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /line 1/);
  });

  test('A3: U+FFFD in the subject fails', () => {
    const r = runHook(`${MOJIBAKE_REPLACEMENT}\n`, 'a3');
    assert.notEqual(r.status, 0);
  });

  test('A4: mojibake in the body also fails', () => {
    const r = runHook(`${MOJIBAKE_BODY}\n`, 'a4');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /line 3/);
  });

  test('A7: quote and emoji mojibake (â€, ðŸ) also fail', () => {
    assert.notEqual(runHook(`${MOJIBAKE_QUOTE}\n`, 'a7a').status, 0);
    assert.notEqual(runHook(`${MOJIBAKE_EMOJI}\n`, 'a7b').status, 0);
  });
});

describe('commit-msg: lets correct text through', () => {
  test('A2: correct accents and ñ pass', () => {
    const r = runHook('chore: adds piñata café résumé\n\n¿Really? ¡Yes!\n', 'a2');
    assert.equal(r.status, 0, r.stderr);
  });

  test('A5: an empty message or only Git comments does not fail', () => {
    const r = runHook(`# Please enter the commit message\n${MOJIBAKE_COMMENT}\n`, 'a5');
    assert.equal(r.status, 0, r.stderr);
  });

  test('A6: with git commit -v, the diff below the scissors does not count', () => {
    const r = runHook(`chore: adds piñata text\n\n${SCISSORS}\n${MOJIBAKE_DIFF}\n`, 'a6');
    assert.equal(r.status, 0, r.stderr);
  });

  test('A8: an Ã followed by ASCII (a legitimate place name) passes', () => {
    const r = runHook('docs: Ãrea payment flow\n', 'a8');
    assert.equal(r.status, 0, r.stderr);
  });
});
