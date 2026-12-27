import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-RTCU-BARGE-IN-THREE-BRANCHES-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT as SIM_WORLD_PACK_ROOT } from '../world-registry.js';

for (const scene of simWorldScenarios) {
  test(`${scene.id}: final transcript drives live branching`, async () => {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(row => row.id === scene.id)).toBe(true);
    const events: unknown[] = [];
    const recorder = createSimWorldRecorder({
      world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1, dir: tmpdir(),
    });
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: scene.id, engine: 'legacy', seed: 1, universeRoot: tmpdir(),
      random: () => 0, device: () => { throw new Error('No device requested'); },
      recorder: { ...recorder, event: (name, data) => { recorder.event(name, data); events.push(data); } },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    expect(await scene.run(ctx)).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  });
}
