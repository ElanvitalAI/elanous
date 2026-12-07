import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-next-skip-blocked-coord-owned.js';

test('WORK-NEXT-SKIP-BLOCKED-COORD-OWNED: the board walk only writes the ready pool cell', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map((event) => event.kind)).toEqual(['cell-blocked', 'coordinator-owned', 'work-next-result']);
  expect(events[2]?.data).toMatchObject({
    result: { code: 0, cell: { id: 'READY' } },
    writes: ['owner:READY'],
    rows: [{
      outcome: 'claimed',
      skipped: {
        blocked: ['BLOCKED blocked-on TEST-LEAD since 2026-12-06T01:00:00Z'],
        'coordinator-owned': ['COORDINATOR'],
      },
    }],
  });
});
