import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-LAND-REPAIR-62342-PROOF.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-62342-PROOF';

test('land repair 62342 proof runs promotion through both engines and keeps refusals red', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62342-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-62342', worldId: 'supervisors', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
