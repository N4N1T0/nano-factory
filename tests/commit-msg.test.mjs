// Excepción al seam `factory` (ver tests/README.md): este test ejercita el
// script del hook commit-msg directamente, porque el hook no es `factory`.
// Las cadenas de mojibake se construyen con códigos (String.fromCharCode) para
// que Biome no las normalice al formatear.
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
const PLUS_MINUS = c(0xc2, 0xb1); // "±" tras Ã: "ñ" doblemente codificada
const SCISSORS = '# ------------------------ >8 ------------------------';

// "aÃ±ade licencia MIT": la corrupción real del historial.
const MOJIBAKE_SUBJECT = `chore: a${A_TILDE}${PLUS_MINUS}ade licencia MIT`;
const MOJIBAKE_REPLACEMENT = `chore: versi${c(0xfffd)}n 0.1.1`;
const MOJIBAKE_BODY = `chore: correcto\n\nEl cuerpo dice ${c(0xc2, 0xbf)}qu${A_TILDE}${c(0xc2, 0xa9)}?`;
const MOJIBAKE_COMMENT = `# a${A_TILDE}${PLUS_MINUS}ade (comentario de git)`;
const MOJIBAKE_QUOTE = `chore: revisa el texto ${c(0xe2, 0x20ac, 0x2122)} del pie`; // â€™ (apóstrofo)
const MOJIBAKE_EMOJI = `chore: ${c(0xf0, 0x178, 0x2dc, 0x2026)} fin`; // ðŸ˜ (emoji)
const MOJIBAKE_DIFF = `+ aviso ${A_TILDE}${PLUS_MINUS}ade`; // línea de diff tras la tijera

function runHook(message, name) {
  const file = join(dir, name);
  writeFileSync(file, message, 'utf8');
  return spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
}

describe('commit-msg: rechaza mojibake', () => {
  test('A1: subject con aÃ±ade falla con código distinto de 0 y mensaje en español', () => {
    const r = runHook(`${MOJIBAKE_SUBJECT}\n`, 'a1');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /línea 1/);
  });

  test('A3: U+FFFD en el subject falla', () => {
    const r = runHook(`${MOJIBAKE_REPLACEMENT}\n`, 'a3');
    assert.notEqual(r.status, 0);
  });

  test('A4: mojibake en el cuerpo también falla', () => {
    const r = runHook(`${MOJIBAKE_BODY}\n`, 'a4');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /línea 3/);
  });

  test('A7: comillas y emoji en mojibake (â€, ðŸ) también fallan', () => {
    assert.notEqual(runHook(`${MOJIBAKE_QUOTE}\n`, 'a7a').status, 0);
    assert.notEqual(runHook(`${MOJIBAKE_EMOJI}\n`, 'a7b').status, 0);
  });
});

describe('commit-msg: deja pasar texto correcto', () => {
  test('A2: tildes y ñ correctas pasan', () => {
    const r = runHook('chore: añade versión árbol edición\n\n¿qué? ¡sí!\n', 'a2');
    assert.equal(r.status, 0, r.stderr);
  });

  test('A5: mensaje vacío o solo comentarios de Git no falla', () => {
    const r = runHook(`# Please enter the commit message\n${MOJIBAKE_COMMENT}\n`, 'a5');
    assert.equal(r.status, 0, r.stderr);
  });

  test('A6: con git commit -v, el diff bajo la tijera no cuenta', () => {
    const r = runHook(`chore: añade texto\n\n${SCISSORS}\n${MOJIBAKE_DIFF}\n`, 'a6');
    assert.equal(r.status, 0, r.stderr);
  });

  test('A8: una Ã seguida de ASCII (topónimo legítimo) pasa', () => {
    const r = runHook('docs: Ãrea de pagos\n', 'a8');
    assert.equal(r.status, 0, r.stderr);
  });
});
