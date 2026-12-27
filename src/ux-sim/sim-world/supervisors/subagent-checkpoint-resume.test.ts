import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './subagent-checkpoint-resume.js';
import { createSimWorldRecorder } from '../recorder.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'checkpoint-scene-'));
  const previousUniverse = process.env.ELANOUS_SIM_UNIVERSE;
  process.env.ELANOUS_SIM_UNIVERSE = '1';
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
    const result = await scene.run({ universeRoot, world: 'supervisors', scenarioId: scene.id, seed: 1,
      engine: 'legacy', random: () => 0, recorder, device: () => { throw new Error('No UI required'); }, readProduct: () => { throw new Error('Unexpected product read'); } });
    expect(result).toEqual({ ok: true });
  } finally {
    if (previousUniverse === undefined) delete process.env.ELANOUS_SIM_UNIVERSE;
    else process.env.ELANOUS_SIM_UNIVERSE = previousUniverse;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);
