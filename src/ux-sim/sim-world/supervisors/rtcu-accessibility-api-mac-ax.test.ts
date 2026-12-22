import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-ACCESSIBILITY-API-MAC-AX-PROOF.js';

test('Mac AX stage 1 validates real helper replies and recovers command admission', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === scenario.id)).toBe(true);
  for (const seed of [0.1, 0.8]) {
    const events: string[] = [];
    const ctx = { random: () => seed, recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('hand.ax.incomplete');
  }
});
