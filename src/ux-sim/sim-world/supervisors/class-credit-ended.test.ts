import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './class-credit-ended.js';

test('CLASS-CREDIT-ENDED: withdrawn · expired · spent → plain notice and the seat cleared · running and offline seats kept', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['refusal-shapes', 'instructor-withdraws', 'class-day-ends', 'share-used-up', 'plain-notice']);
}, 60000);
