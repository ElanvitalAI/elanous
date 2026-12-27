import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './RAIL-UPDATE-ALL-TIMEOUT.js';

for (const scenarioId of ['RAIL-UPDATE-ALL-TIMEOUT', 'RAIL-UPDATE-ALL-TIMEOUT-EDGES', 'RAIL-UPDATE-ALL-TIMEOUT-EVENT']) {
  test(scenarioId, async () => {
    const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'rail-timeout-'));
    try {
      const scene = simWorldScenarios.find(s => s.id === scenarioId)!;
      const context = { world: 'supervisors', scenarioId, engine: 'graph', seed: 1, universeRoot } as const;
      const recorder = createSimWorldRecorder({ ...context, scenario: scenarioId, dir: universeRoot });
      expect(await scene.run({ ...context, recorder, random: () => 0.5, device: () => { throw new Error('Unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
