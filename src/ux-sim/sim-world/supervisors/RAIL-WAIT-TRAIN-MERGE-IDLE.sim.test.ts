import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RAIL-WAIT-TRAIN-MERGE-IDLE.js';

test('RAIL-WAIT-TRAIN-MERGE-IDLE scene is green on every seed', async () => {
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), 'rail-wait-'));
    try {
      const out = await simWorldScenarios[0]!.run({ world: 'supervisors', scenarioId: 'RAIL-WAIT-TRAIN-MERGE-IDLE', seed, engine: 'legacy', universeRoot: root } as never);
      expect(out).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 60_000);
