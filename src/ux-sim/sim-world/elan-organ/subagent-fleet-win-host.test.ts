import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-SUBAGENT-FLEET-WIN-HOST-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'windows-subagent-'));
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'elan-organ', scenario: scene.id, engine: 'legacy', seed: 1 });
    expect(await scene.run({ universeRoot, recorder, world: 'elan-organ', scenarioId: scene.id,
      engine: 'legacy', seed: 1, random: () => 0, device: () => { throw Error('No UI device needed'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
