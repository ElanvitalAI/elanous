import { expect, test } from 'bun:test';
import { summarizeHostWork } from './idle-capacity.js';

test('host work attributes completions to their placements and leaves missing evidence unknown', () => {
  const rows = summarizeHostWork([
    { ts: '2026-12-27T00:00:00Z', kind: 'placed', host: 'a', batch: 'b' },
    { ts: '2026-12-27T02:00:00Z', kind: 'batch-harvested', batch: 'b' },
    { ts: '2026-12-27T02:01:00Z', kind: 'batch-harvested', batch: 'b' },
    { at: '2026-12-27T02:05:00Z', ev: 'launched', key: 'g', host: 'a' },
    { at: '2026-12-27T02:10:00Z', ev: 'done', key: 'g' },
    { at: '2026-12-27T04:10:00Z', ev: 'done', host: 'missing' },
  ], ['a', 'missing'], new Date('2026-12-27T01:37:00Z'), new Date('2026-12-27T03:37:00Z'));
  expect(rows.a).toEqual({ placed: 1, finished: 2, gateFinished: 1, conductorFinished: 1 });
  expect(rows.missing).toEqual({ placed: 0, finished: null, gateFinished: 0, conductorFinished: 0 });
});

test('out of order events and invalid window do not invent completions', () => {
  const from = new Date('2026-12-27T01:00:00Z'), end = new Date('2026-12-27T03:00:00Z');
  const events = [{ at: '2026-12-27T02:30:00Z', ev: 'done', key: 'x' }, { at: '2026-12-27T02:00:00Z', ev: 'launched', host: 'h', key: 'x' }];
  expect(summarizeHostWork(events, ['h'], from, end).h.finished).toBe(1);
  expect(summarizeHostWork(events, ['h'], end, from).h.finished).toBeNull();
});
