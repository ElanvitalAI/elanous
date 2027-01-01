import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair 58739 proof runs the repaired scene through both sim engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-58739-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'proof',
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-58739-PROOF',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectFile: resolve(import.meta.dir, '../src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-58739-PROOF.json'),
      expectBaseFile: null,
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toEqual(expect.arrayContaining([
      expect.objectContaining({ scenario: 'GOAL-LAND-REPAIR-58739-PROOF', engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass' }),
      expect.objectContaining({ scenario: 'GOAL-LAND-REPAIR-58739-PROOF', engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass' }),
    ]));
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
