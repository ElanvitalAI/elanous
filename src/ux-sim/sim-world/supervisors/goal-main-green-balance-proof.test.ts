import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-main-green-balance-proof.js';

test('GOAL-MAIN-GREEN-BALANCE-PROOF replays four baseline reds and keeps the outside input', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    world: 'supervisors',
    scenarioId: 'GOAL-MAIN-GREEN-BALANCE-PROOF',
    seed: 1,
    engine: 'legacy',
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['GOAL-MAIN-GREEN-BALANCE-PROOF']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events[0]?.kind).toBe('goal-main-green-balance-proof');
  expect((events[0]?.data as { reds: number }).reds).toBe(4);
});
