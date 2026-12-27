import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-CARD-PROCESS-REPLAY-VIEW-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scene.id)).toBe(true);
  expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, engine: 'legacy', seed: 1,
    universeRoot: process.env.TMPDIR!, random: () => 0,
    device: () => { throw new Error('No device required'); },
    readProduct: () => { throw new Error('Unexpected product read'); },
    recorder: { event() {} } as unknown as SimWorldScenarioContext['recorder'],
  })).toEqual({ ok: true });
});
