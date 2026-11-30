// PRINCIPLES-LINT · 우회 0 — every generator that writes a cell through the store (addItem / addItems outside the CLI) declares
// its CellOrigin, so the cell door judges it as what it is. A generator call without `origin` would pass as a hand.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../..');
const SKIP_DIR = new Set(['node_modules', 'fixtures', '__fixtures__', 'sim-world', 'dashboard']);
// the store itself · the CLI (a hand at the door) · sim drivers (scenes on a throwaway universe)
const NOT_A_GENERATOR = /^src\/(?:release-loop\/checklist\.ts|cli\/)|\.(?:test|driver)\.ts$/;
// NO-AUTO-PAPER-CELLS (#40918) removed the judge butler's E4/FU cell writer — nothing is pending removal any more
const PENDING_REMOVAL = new Set<string>();

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) sources(abs, out);
    else if (/\.tsx?$/.test(name)) out.push(relative(ROOT, abs));
  }
  return out;
}

/** The argument text of each `addItem(` / `addItems(` call (balanced parentheses). */
function calls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\baddItems?\(/g)) {
    if (/function\s+$/.test(text.slice(Math.max(0, m.index! - 12), m.index!))) continue;
    let depth = 0; let i = m.index! + m[0].length - 1;
    for (; i < text.length; i++) { if (text[i] === '(') depth++; else if (text[i] === ')' && --depth === 0) break; }
    out.push(text.slice(m.index!, i + 1));
  }
  return out;
}

test('every store cell writer outside the CLI declares its origin (the cell door has no bypass)', () => {
  const missing: string[] = [];
  for (const file of sources(join(ROOT, 'src'))) {
    if (NOT_A_GENERATOR.test(file) || PENDING_REMOVAL.has(file)) continue;
    const text = readFileSync(join(ROOT, file), 'utf8');
    if (!/\baddItems?\(/.test(text)) continue;
    for (const call of calls(text)) if (!/\borigin\s*:/.test(call)) missing.push(`${file}: ${call.slice(0, 80).replace(/\s+/g, ' ')}`);
  }
  expect(missing).toEqual([]);
}, 60_000); // walks all of src/ — a loaded gate host took 12.7 s (11-30)
