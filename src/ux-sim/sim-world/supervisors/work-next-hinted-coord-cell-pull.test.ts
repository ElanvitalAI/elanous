import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-next-hinted-coord-cell-pull.js';

test('WORK-NEXT-HINTED-COORD-CELL-PULL: hinted hand writes the coordinator cell · others exit 3 · expiry / alias / hold edges', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map((e) => e.kind)).toEqual(['board', 'hinted-hand', 'other-hand', 'expired-hint', 'hint-seat-alias', 'hint-seat-alias', 'coordinator-hold']);
  expect(events[1]?.data).toMatchObject({ result: { code: 0, cell: { id: 'TC-CELL', owner: 'TC' } }, writes: ['writer:TC-CELL'] });
  expect(events[2]?.data).toMatchObject({ result: { code: 3 }, writes: [] });
});
