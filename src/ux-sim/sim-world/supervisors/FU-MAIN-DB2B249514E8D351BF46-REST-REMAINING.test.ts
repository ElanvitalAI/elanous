import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './FU-MAIN-DB2B249514E8D351BF46-REST-REMAINING.js';

test('the real fallback path emits one answer on consecutive turns', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-router-fallback-'));
  const scene = simWorldScenarios[0]!;
  try {
    for (let i = 0; i < 2; i++) {
      const result = await scene.run({ universeRoot: root, world: 'supervisors', scenarioId: scene.id, engine: 'graph', seed: 1,
        random: () => 0.5, device() { throw new Error('No device'); },
        readProduct() { throw new Error('Unexpected product read'); },
        recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'graph', seed: 1 }) });
      expect(result).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 10000);
