import { expect, test } from 'bun:test';
import { measure, simWorldScenarios } from './FU-MAIN-A285C36395794D15CC61-REST-OPEN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('idle info mail batches by the deadline and keeps the steward window', async () => {
  expect(measure()).toEqual({ early: 0, turns: [{ at: 65_000, ids: [701, 702, 703] }], remaining: 0, stewardEarly: 0, stewardDue: 1 });
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0].run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
});
