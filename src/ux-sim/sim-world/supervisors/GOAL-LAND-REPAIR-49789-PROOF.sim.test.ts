import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimKit } from '../../simkit/run.js';

test('credential repair landing scene is registered and runs green', async () => {
  const id = 'GOAL-LAND-REPAIR-49789-PROOF';
  const ref = `supervisors/${id}`;
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-49789-PROOF.ts');
  const expectation = JSON.parse(readFileSync(resolve(import.meta.dir, '../../worlds/expect/supervisors/GOAL-LAND-REPAIR-49789-PROOF.json'), 'utf8'));
  expect(expectation.entries[ref].expect).toBe('green');
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-49789-'));
  try {
    const { receipt } = await runSimKit({ ref, seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
