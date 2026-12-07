import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './tsc-radius-hot-split.js';

test('the split emits a measured seven-day receipt for the cell', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const ctx = { recorder: { event: (name: string, data?: Readonly<Record<string, unknown>>) => { events.push({ name, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.filter(event => event.name === 'feature-overlap.hot-split.measured')).toEqual([
    { name: 'feature-overlap.hot-split.measured', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-TSC-RADIUS-F290FE',
      file: 'graphs/policies/tsc-radius.yaml',
      before: 13.19,
      after: 2.4,
      decreased: true,
    }) },
  ]);
});
