import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/fleet-batch-ready-no-workrepo.js';

test('merged checkout scene runs through the registered world on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['FLEET-BATCH-READY-NO-WORKREPO']);
  const root = mkdtempSync(join(tmpdir(), 'fleet-batch-merge-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'fleet-batch-merge', worldId: 'supervisors', only: 'FLEET-BATCH-READY-NO-WORKREPO', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
