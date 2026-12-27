import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-NODE-PART-FROM-THE-MIRROR.js';

test('signed mirror scene drives the shipped installer', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: 'WIN-NODE-PART-FROM-THE-MIRROR', engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['win.node.signed.mirror']);
});
