import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { countSource, growth, readBaseline } from '../../scripts/ratchets/llm-catalog-literals.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('guardian fuel scenarios do not add model ID literals beyond their frozen allowance', () => {
  const source = readFileSync(new URL('./sim-world/guardian/scenarios.ts', import.meta.url), 'utf8');
  expect(growth({ 'src/ux-sim/sim-world/guardian/scenarios.ts': countSource(source) }, readBaseline().counts)).toEqual([]);
});

test('guardian repair sources stay within the frozen model ID allowance', () => {
  const files = ['src/kit/guardian-stable/index.ts', 'src/ux-sim/sim-world/guardian/scenarios.ts'];
  const counts = Object.fromEntries(files.map(file => [file, countSource(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'))]));
  expect(growth(counts, readBaseline().counts)).toEqual([]);
});

test('guardian sustained demand proof runs through both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62764-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-62764', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62764-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('guardian sustained demand proof remains green on repeated runs in the same state root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62764-repeat-'));
  try {
    for (const runId of ['land-repair-first', 'land-repair-second']) {
      const result = await runSimWorlds({ stateRoot: root, runId, worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62764-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('guardian catalog-backed fuel scenarios run through both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62764-fuel-'));
  try {
    for (const only of ['GRD-FUEL-SUB-FIRST', 'GRD-FUEL-REVIEW-NEVER-FORBIDDEN']) {
      const result = await runSimWorlds({ stateRoot: root, runId: `fuel-${only}`, worldId: 'guardian', only, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
