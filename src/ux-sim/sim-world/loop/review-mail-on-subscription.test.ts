import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './review-mail-on-subscription.js';

test('REVIEW-MAIL-ON-SUBSCRIPTION · the shipped card and policy never ask a paid or GLM step', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_kind: string, data: unknown) => { events.push(data); } } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = events[0] as Record<string, { asked: string[]; paid: string[] }>;
  expect(rows.nothingLeft!.paid).toEqual([]);
  expect(rows.nothingLeft!.asked).not.toEqual([]);
});
