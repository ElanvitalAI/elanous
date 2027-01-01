import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './mission-run-one-per-goal.js';

for (const id of ['REBUILD-PR-61358-PROOF', 'MISSION-RUN-ONE-PER-GOAL', 'REBUILD-PR-61685-PROOF', 'GOAL-LAND-REPAIR-62323-PROOF']) {
  test(`${id} executes the mission admission scene`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'mission-one-goal-'));
    const priorExit = process.exitCode;
    try {
      const scene = simWorldScenarios.find(s => s.id === id);
      expect(scene).toBeDefined();
      const result = await scene!.run({ universeRoot: root, recorder: { event() {} } } as never);
      expect(result).toEqual({ ok: true });
    } finally {
      process.exitCode = priorExit ?? 0;
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
}
