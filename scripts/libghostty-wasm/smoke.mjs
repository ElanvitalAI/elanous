import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[2];
assert.ok(dir, 'usage: node smoke.mjs ARTIFACT_DIRECTORY');
const version = readFileSync(join(dir, 'VERSION'), 'utf8').trim();
assert.equal(version, '1.0.2');
const wasm = readFileSync(join(dir, 'ghostty-vt.wasm'));
const e = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports;
let bytes = new Uint8Array(e.memory.buffer);
let p = e.ghostty_version(), end = p;
assert.ok(p, 'version pointer');
while (end < bytes.length && bytes[end]) end++;
assert.ok(end < bytes.length, 'terminated version');
assert.equal(new TextDecoder().decode(bytes.subarray(p, end)), version);
const slot = e.ghostty_wasm_alloc_opaque();
assert.ok(slot);
let terminal = 0, input = 0, result = 0;
try {
  assert.equal(e.ghostty_terminal_new(0, slot, 80, 24), 0);
  terminal = e.ghostty_wasm_take_opaque(slot);
  assert.ok(terminal);
  const cursor = () => {
    assert.equal(e.ghostty_terminal_get(terminal, 3, result), 0); // cursor X
    const x = new DataView(e.memory.buffer).getUint16(result, true);
    assert.equal(e.ghostty_terminal_get(terminal, 4, result), 0); // cursor Y
    return [x, new DataView(e.memory.buffer).getUint16(result, true)];
  };
  result = e.ghostty_wasm_alloc(2);
  assert.ok(result);
  // Empty ABI input: a zero-length write is accepted and leaves a fresh terminal's cursor at the origin.
  e.ghostty_terminal_vt_write(terminal, result, 0);
  assert.deepEqual(cursor(), [0, 0]);
  console.log('PASS ABI empty input cursor=(0,0)');
  const text = new TextEncoder().encode('abc\x1b[2;5HZ');
  input = e.ghostty_wasm_alloc(text.length);
  assert.ok(input);
  new Uint8Array(e.memory.buffer).set(text, input);
  e.ghostty_terminal_vt_write(terminal, input, text.length);
  assert.deepEqual(cursor(), [5, 1]);
  console.log(`PASS VERSION=${version}; actual ABI terminal write cursor=(5,1)`);
  e.ghostty_wasm_free(input, text.length); input = 0;
} finally {
  if (result) e.ghostty_wasm_free(result, 2);
  if (input) e.ghostty_wasm_free(input, 10);
  if (terminal) e.ghostty_terminal_free(terminal);
  e.ghostty_wasm_free_opaque(slot);
}
