import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-LAND-REPAIR-61604-PROOF.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-61604-PROOF';

test('land repair 61604 proof runs the real resolver on both engines and seeds', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61604-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ stateRoot: join(root, String(seed)), runId: `land-repair-61604-${seed}`, worldId: 'supervisors', only: id, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
