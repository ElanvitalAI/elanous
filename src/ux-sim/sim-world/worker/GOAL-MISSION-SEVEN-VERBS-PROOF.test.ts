import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-MISSION-SEVEN-VERBS-PROOF.js';
import { createSimWorldRecorder } from '../recorder.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-verbs-'));
  try {
    expect(await scene.run({ universeRoot: root, world: 'worker', scenarioId: scene.id, engine: 'graph', seed: 1,
      random: () => 0.5, device() { throw new Error('No device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ dir: root, world: 'worker', scenario: scene.id, engine: 'graph', seed: 1 }),
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
