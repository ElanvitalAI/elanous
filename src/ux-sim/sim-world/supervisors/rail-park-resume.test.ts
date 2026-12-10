import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { observeParkResume, simWorldScenarios } from './rail-park-resume.js';

const SEEDS = [1, 2, 3] as const;

test('RAIL-PARK-RESUME keeps registered-service work through the scene across three seeds', async () => {
  const direct = observeParkResume();
  expect(direct.kept).toBe(true);
  expect(direct.receipted).toBe(true);
  expect(direct.outsideHeld).toBe(true);
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['RAIL-PARK-RESUME']);
  for (const seed of SEEDS) {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'RAIL-PARK-RESUME',
      seed,
      engine: 'legacy',
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events[0]?.kind).toBe('rail-park-resume');
  }
});
