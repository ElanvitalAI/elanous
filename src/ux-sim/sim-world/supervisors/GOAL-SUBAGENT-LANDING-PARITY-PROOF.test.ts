import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-SUBAGENT-LANDING-PARITY-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-landing-context-'));
  try {
    expect(await scene.run({
      world: 'supervisors', scenarioId: scene.id, engine: 'graph', seed: 1,
      universeRoot: root, random: () => 0,
      recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'graph', seed: 1 }),
      device() { throw new Error('No device required'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 2 * 30_000); // Source: train/claim-busy.sim.test.ts gives one graph run 30s; each parity scene runs two.
