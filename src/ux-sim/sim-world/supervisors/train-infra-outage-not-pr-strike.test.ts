import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './train-infra-outage-not-pr-strike.js';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const contextFor = (seed: number, engine: 'legacy' | 'graph'): SimWorldScenarioContext => ({
  world: 'supervisors',
  scenarioId: 'TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE',
  seed,
  engine,
  universeRoot: '/nonexistent',
  recorder: { event: () => {} },
  random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
  device: () => { throw new Error('no device'); },
} as unknown as SimWorldScenarioContext);

test('TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE passes across seeds 1-5 on both engines', async () => {
  const outcomes: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = await simWorldScenarios[0]!.run(contextFor(seed, engine));
      outcomes.push(`${engine}/${seed} ${r.ok ? 'green' : `${r.reason}: ${r.diff}`}`);
    }
  }
  expect(outcomes).toEqual([
    'legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green',
    'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green',
  ]);
}, 30_000);
