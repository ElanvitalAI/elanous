import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { runSimWorlds } from '../kernel.js';

const CELL = 'HEAL-FIX-TRAIN-WAKES-NOBODY-2612251848';
const PR_FILES = [
  { path: 'src/ux-sim/sim-world/supervisors/heal-fix-train-wakes-nobody-2612251848.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/supervisors/heal-fix-train-wakes-nobody-2612251848.json', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/supervisors/heal-fix-train-wakes-nobody-2612251848.yaml', removed: '0' },
];
const REFUSAL = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;

test('train hold-expiry scene runs through the shipped supervisors door', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-58135-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: CELL,
      stateRoot,
      runId: 'proof',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180000);

test('the HQ body note clears the proof-only refusal without changing product code', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const facts = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    names: [CELL],
    cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
  };
  expect(proofOnly(PR_FILES, { ...facts, body: '' })?.reason).toBe(REFUSAL);
  const note = readFileSync('artifacts/pr-body-note-58135.txt', 'utf8');
  expect(note).toContain('PR #58135');
  expect(note).toContain('Changes: tests only — this PR registers and asserts the existing train hold-expiry progress proof without changing product behavior.');
  expect(proofOnly(PR_FILES, { ...facts, body: note })).toBeNull();
});
