import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-IMMUNE-DR-READINESS-ANTIGEN-PROOF.js';

for (const scene of simWorldScenarios) {
  test(scene.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'immune-dr-'));
    try {
      const result = await scene.run({
        universeRoot, world: 'supervisors', scenarioId: scene.id, engine: 'legacy', seed: 1,
        random: () => 0, recorder: { event() {} }, device() { throw new Error('No devices'); },
      });
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
