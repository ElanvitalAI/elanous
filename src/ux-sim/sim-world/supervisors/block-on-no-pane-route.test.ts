import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './block-on-no-pane-route.js';

test('BLOCK-ON-NO-PANE-ROUTE refuses an explicit no-pane target before any write', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_kind: string, data: unknown) => { events.push(data); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(4);
});
