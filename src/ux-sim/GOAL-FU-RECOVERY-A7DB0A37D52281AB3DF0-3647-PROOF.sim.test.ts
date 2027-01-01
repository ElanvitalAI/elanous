import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-FU-RECOVERY-A7DB0A37D52281AB3DF0-3647-PROOF.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-RECOVERY-A7DB0A37D52281AB3DF0-3647-PROOF';

test('canary diagnostic scene is registered and passes on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'canary-scene-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'canary-scene', worldId: 'supervisors', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
