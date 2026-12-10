import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { observeSnapshot, simWorldScenarios } from './git-occam-train-serve.js';

const HEAD = 'a'.repeat(40);

test('GIT-OCCAM-TRAIN-SERVE reads the shared snapshot through the registered scene', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    world: 'supervisors',
    scenarioId: 'GIT-OCCAM-TRAIN-SERVE',
    seed: 1,
    engine: 'legacy',
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as unknown as SimWorldScenarioContext;
  const direct = observeSnapshot();
  expect(direct.head).toBe(HEAD);
  expect(direct.mainFresh).toBe(true);
  expect(direct.fetches).toBe(0);
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['GIT-OCCAM-TRAIN-SERVE']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events[0]?.kind).toBe('git-occam.snapshot');
});
