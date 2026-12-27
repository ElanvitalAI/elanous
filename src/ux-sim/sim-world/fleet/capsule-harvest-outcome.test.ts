import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-CAPSULE-HARVEST-OUTCOME-ROW-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'harvest-outcomes-'));
  try {
    const run = { world: 'fleet', engine: 'graph', seed: 1 } as const;
    expect(await scene.run({ ...run, scenarioId: scene.id, universeRoot, random: () => 0,
      device: () => { throw Error('No devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scene.id }),
    })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
