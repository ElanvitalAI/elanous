import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-RTCU-TAILNET-REMOTE-HELPER-NEXT-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('tailnet discovery reaches the real CLI and authorized SSH execution', async () => {
  const scene = simWorldScenarios[0]!;
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scene.id)).toBe(true);
  const events: unknown[] = [];
  expect(await scene.run({ seed: 1, recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
});
