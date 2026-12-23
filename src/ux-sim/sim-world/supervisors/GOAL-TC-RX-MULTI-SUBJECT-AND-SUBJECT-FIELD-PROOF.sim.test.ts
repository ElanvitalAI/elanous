import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-TC-RX-MULTI-SUBJECT-AND-SUBJECT-FIELD-PROOF.js';

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'tc-rx-multi-subject-'));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        only: scene.id,
        engine: 'graph',
        seed: 1,
        stateRoot: universeRoot,
        runId: scene.id,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((r) => r.actual)).toEqual(['pass']);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
