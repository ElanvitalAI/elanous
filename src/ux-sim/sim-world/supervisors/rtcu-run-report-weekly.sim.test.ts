import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-RTCU-RUN-REPORT-WEEKLY-PROOF.js';

for (const scene of simWorldScenarios) {
  test(scene.title, async () => {
    const root = mkdtempSync(join(tmpdir(), 'rtcu-weekly-'));
    try {
      const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
      expect(await scene.run({
        universeRoot: root, scenarioId: scene.id, seed: 1, world: 'supervisors', engine: 'legacy',
        random: () => 0.5, recorder, device: () => { throw new Error('No devices required'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
      })).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
