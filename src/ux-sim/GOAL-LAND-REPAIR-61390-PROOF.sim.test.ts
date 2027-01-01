import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-61390-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-61390-PROOF';

test('pregate capacity and host loss agree with the desk in the real simulation', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61390-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ stateRoot: join(root, String(seed)), runId: `land-repair-61390-${seed}`, worldId: 'supervisors', only: id, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
