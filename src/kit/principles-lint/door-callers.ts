import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP_DIR = new Set(['node_modules', 'fixtures', '__fixtures__', 'sim-world', 'dashboard']);
const NOT_A_GENERATOR = /^src\/(?:release-loop\/checklist\.ts|kit\/principles-lint\/door-callers\.ts|cli\/)|\.(?:test|driver)\.ts$/;
const FORWARDED = new Map([
  ['src/kit/fleet-conductor/graph-nodes.ts', { calls: ['addItem(version, cell, { allowDuplicateId: true })'], author: 'src/kit/fleet-conductor/graph-nodes.ts', authored: /d\.ports\.addPregateRepair\(version, \{[\s\S]*?origin:/u }],
  ['src/kit/elan-organ/dev-task.ts', { calls: ['addItem(version ?? liveWorkingVersion().version, cell)'], author: 'src/kit/elan-organ/dev-task.ts', authored: /origin: \{ by: 'generator', generator: 'elan-organ-dev-task'/u }],
  ['src/ux-sim/elan-sim/sweep/board.ts', { calls: ['addItem(liveWorkingVersion().version, cell)'], author: 'src/ux-sim/elan-sim/sweep/findings.ts', authored: /origin: \{ by: 'generator', generator: 'elan-sim-sweep'/u }],
  ['src/release-loop/sim-forward-hole.ts', { calls: ['addItem(version: string, input: ChecklistAddInput)', 'addItem(version, input)', 'addItem(input.hole.version, debtInput)'], author: 'src/release-loop/sim-forward-hole.ts', authored: /origin: \{ by: 'generator', generator: 'sim-forward-hole'/u }],
]);

function sources(root: string, dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) sources(root, abs, out);
    else if (/\.tsx?$/.test(name)) out.push(relative(root, abs));
  }
  return out;
}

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

/** The same cell-writer audit used by the regression test, with an explicit source root for simulations. */
export function missingCellOrigins(root: string): string[] {
  const missing: string[] = [];
  for (const file of sources(root, join(root, 'src'))) {
    if (NOT_A_GENERATOR.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    if (!/\baddItems?\(/.test(text)) continue;
    const forwarding = FORWARDED.get(file);
    for (const call of calls(text)) {
      if (/\borigin\s*:/.test(call)) continue;
      if (forwarding?.calls.includes(call) && forwarding.authored.test(readFileSync(join(root, forwarding.author), 'utf8'))) continue;
      missing.push(`${file}: ${call.slice(0, 80).replace(/\s+/g, ' ')}`);
    }
  }
  return missing;
}
