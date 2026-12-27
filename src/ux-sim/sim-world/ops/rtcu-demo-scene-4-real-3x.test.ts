import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './rtcu-demo-scene-4-real-3x.js';

test('scene exercises consecutive runs, failover, vision and consent', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-scene4-'));
  const scenario = simWorldScenarios[0]!;
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'ops', scenario: scenario.id, engine: 'legacy', seed: 1 });
    expect(await scenario.run({ world: 'ops', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot, recorder, random: () => 0, device: () => { throw Error('No device expected'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
