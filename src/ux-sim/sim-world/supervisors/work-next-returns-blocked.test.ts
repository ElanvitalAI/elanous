import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-next-returns-blocked.js';

test('WORK-NEXT-RETURNS-BLOCKED is registered as green in the discovered expectation table', () => {
  const table = readSimWorldExpectTable(fileURLToPath(new URL('../../worlds/sim-world-expect.json', import.meta.url)));
  expect(table.entries['supervisors/WORK-NEXT-RETURNS-BLOCKED']?.expect).toBe('green');
});

test('WORK-NEXT-RETURNS-BLOCKED: held and pool blocks are skipped until disposition changes', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map((e) => e.kind)).toEqual(['blocked-skipped', 'blocked-only', 'held-released', 'pool-released']);
  expect(events[0]?.data).toMatchObject({ result: { code: 0, cell: { id: 'FREE' } }, writes: ['owner:FREE'] });
  expect(events[1]?.data).toMatchObject({ result: { code: 3 }, writes: [] });
  expect(events[2]?.data).toMatchObject({ result: { code: 4, cell: { id: 'HELD-BLOCKED' } }, writes: [] });
  expect(events[3]?.data).toMatchObject({ result: { code: 0, cell: { id: 'POOL-BLOCKED' } }, writes: ['owner:POOL-BLOCKED'] });
});
