import { expect, test } from 'bun:test';
import { simWorldScenarios } from './FU-MAIN-389943CDE803A367C2FE-REST-OPEN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the root disk recovery scene runs the named check and the existing suite', async () => {
  const events: Array<{ selection: string; passes: number }> = [];
  const ctx = { recorder: { event: (_name: string, data: { selection: string; passes: number }) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([
    { selection: 'pregate: root_free_kb holds until repaired', passes: 1 },
    { selection: 'all', passes: 23 },
  ]);
});
