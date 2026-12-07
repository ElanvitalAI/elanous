import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-next-host-disk-gate.js';

test('WORK-NEXT-HOST-DISK-GATE · parking cannot trigger another claim on a disk-constrained host', async () => {
  const events: string[] = [];
  const ctx = {
    seed: 1,
    recorder: { event: (kind: string) => { events.push(kind); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['disk-sample', 'cell-parked', 'disk-sample', 'disk-sample', 'disk-sample', 'work-next-results']);
});
