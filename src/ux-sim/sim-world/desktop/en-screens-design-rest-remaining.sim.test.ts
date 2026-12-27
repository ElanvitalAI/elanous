import { expect, test } from 'bun:test';
import { simWorldScenarios } from './en-screens-design-rest-remaining.js';
import { simWorldScenarios as delivered } from '../ops/en-screens-design.js';
import type { SimWorldScenarioContext } from '../types.js';

test('remaining design scene preserves failures from the delivered scene', async () => {
  const original = delivered[0]!.run;
  const failure = { ok: false as const, reason: 'delivered failed', diff: 'regression' };
  const events: string[] = [];
  delivered[0]!.run = async () => failure;
  try {
    const ctx = { recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual(failure);
    expect(events).toEqual([]);
  } finally {
    delivered[0]!.run = original;
  }
});
