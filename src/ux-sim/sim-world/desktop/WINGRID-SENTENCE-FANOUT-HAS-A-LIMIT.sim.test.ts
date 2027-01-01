import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WINGRID-SENTENCE-FANOUT-HAS-A-LIMIT.js';
import type { SimWorldScenarioContext } from '../types.js';

test.each([1, 2, 3])('WINGRID-SENTENCE-FANOUT-HAS-A-LIMIT seed %d', async seed => {
  const events: unknown[] = [];
  const recorder = { event: (_kind: string, data?: Readonly<Record<string, unknown>>) => events.push(data), step: () => {}, seam: () => {}, onNodeEntry: () => {}, onProgress: () => {}, nodeLifecycle: () => {}, claim: async () => undefined } as unknown as SimWorldScenarioContext['recorder'];
  const outcome = await simWorldScenarios[0]!.run({
    world: 'desktop', scenarioId: 'WINGRID-SENTENCE-FANOUT-HAS-A-LIMIT', seed, engine: 'legacy', universeRoot: '.',
    readProduct: () => '', random: () => 0.5, device: <T>(_id: string): T => undefined as T, recorder,
  });
  expect(outcome).toEqual({ ok: true });
  expect(events).toHaveLength(1);
});
