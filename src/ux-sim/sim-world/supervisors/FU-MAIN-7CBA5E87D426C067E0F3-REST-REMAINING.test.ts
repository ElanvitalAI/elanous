import { expect, test } from 'bun:test';
import { simWorldScenarios } from './FU-MAIN-7CBA5E87D426C067E0F3-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../types.js';

test('graph compose and duplicate answer scene enters real product paths', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['graph-compose-and-condition-rest']);
});
