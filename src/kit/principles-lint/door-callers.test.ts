// PRINCIPLES-LINT · 우회 0 — every generator that writes a cell through the store (addItem / addItems outside the CLI) declares
// its CellOrigin, so the cell door judges it as what it is. A generator call without `origin` would pass as a hand.
import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { runPlaceholderProofScene } from '../../ux-sim/sim-world/supervisors/placeholder-proof-cell-creators.js';

const ROOT = resolve(import.meta.dir, '../../..');
const SKIP_DIR = new Set(['node_modules', 'fixtures', '__fixtures__', 'sim-world', 'dashboard']);
// the store itself · the CLI (a hand at the door) · sim drivers (scenes on a throwaway universe)
const NOT_A_GENERATOR = /^src\/(?:release-loop\/checklist\.ts|cli\/)|\.(?:test|driver)\.ts$/;
// These store ports forward already-authored inputs. Check their production call sites below.
const FORWARDED = new Map([
  ['src/kit/fleet-conductor/graph-nodes.ts', { calls: ['addItem(version, cell, { allowDuplicateId: true })'], author: 'src/kit/fleet-conductor/graph-nodes.ts', authored: /d\.ports\.addPregateRepair\(version, \{[\s\S]*?origin:/u }],
  ['src/kit/elan-organ/dev-task.ts', { calls: ['addItem(version ?? liveWorkingVersion().version, cell)'], author: 'src/kit/elan-organ/dev-task.ts', authored: /origin: \{ by: 'generator', generator: 'elan-organ-dev-task'/u }],
  ['src/ux-sim/elan-sim/sweep/board.ts', { calls: ['addItem(liveWorkingVersion().version, cell)'], author: 'src/ux-sim/elan-sim/sweep/findings.ts', authored: /origin: \{ by: 'generator', generator: 'elan-sim-sweep'/u }],
  ['src/release-loop/sim-forward-hole.ts', { calls: ['addItem(version: string, input: ChecklistAddInput)', 'addItem(version, input)', 'addItem(input.hole.version, debtInput)'], author: 'src/release-loop/sim-forward-hole.ts', authored: /origin: \{ by: 'generator', generator: 'sim-forward-hole'/u }],
]);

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
    if (NOT_A_GENERATOR.test(file)) continue;
    const text = readFileSync(join(ROOT, file), 'utf8');
    if (!/\baddItems?\(/.test(text)) continue;
    const forwarding = FORWARDED.get(file);
    for (const call of calls(text)) {
      if (/\borigin\s*:/.test(call)) continue;
      if (forwarding?.calls.includes(call) && forwarding.authored.test(readFileSync(join(ROOT, forwarding.author), 'utf8'))) continue;
      missing.push(`${file}: ${call.slice(0, 80).replace(/\s+/g, ' ')}`);
    }
  }
  expect(missing).toEqual([]);
}, 60_000); // walks all of src/ — a loaded gate host took 12.7 s (11-30)

test('the store pins generated placeholder proofs and leaves full contracts placeable', async () => {
  const root = mkdtempSync('/tmp/placeholder-proof-');
  try {
    expect(await runPlaceholderProofScene(root)).toEqual({
      disposition: 'block', refusalWithCodeKind: 'disposition block',
      contract: 'goal-contract@1', contractDisposition: undefined, liveDebt: 'block', oldLiveDebt: 'block',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
