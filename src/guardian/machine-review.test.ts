import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWaitByHost, measureReviewWindow, summarizeHostWork, tailEvents } from './machine-review.js';

test('idle requires a complete window of reachable host observations', () => {
  const now = new Date('2026-12-27T03:37:00Z');
  const sample = (minutesAgo: number, load1 = 1, reachable = true) => ({ at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), load1, ncpu: 32, memAvailGb: 48, reachable });
  const samples = [sample(120), sample(90), sample(60), sample(30), sample(0)];
  const window = measureReviewWindow(samples, now, 120, 30, 0.5);
  expect(window).toMatchObject({ measured: true, idle: true });
  expect(window.minFreeMemoryGb).toBe(samples[0]!.memAvailGb);
  expect(measureReviewWindow([sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: false, idle: null });
  expect(measureReviewWindow([sample(120), sample(60), sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: false, idle: null });
  expect(measureReviewWindow([sample(120), sample(90), sample(60, 1, false), sample(30), sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: false, idle: null });
  expect(measureReviewWindow([sample(120), sample(90), sample(60, 24), sample(30), sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: true, idle: false });
});

test('host work attributes completions to their placements and leaves missing evidence unknown', () => {
  const rows = summarizeHostWork([
    { ts: '2026-12-27T00:00:00Z', kind: 'placed', host: 'a', batch: 'b' },
    { ts: '2026-12-27T02:00:00Z', kind: 'batch-harvested', batch: 'b' },
    { ts: '2026-12-27T02:01:00Z', kind: 'batch-harvested', batch: 'b' },
    { at: '2026-12-27T02:05:00Z', ev: 'launched', key: 'g', host: 'a', kind: 'pregate' },
    { at: '2026-12-27T02:10:00Z', ev: 'done', key: 'g', kind: 'pregate' },
    { at: '2026-12-27T04:10:00Z', ev: 'done', host: 'missing' },
  ], ['a', 'missing'], new Date('2026-12-27T01:37:00Z'), new Date('2026-12-27T03:37:00Z'));
  expect(rows.a).toEqual({ placed: 1, finished: 2, gateFinished: 1, conductorFinished: 1 });
  expect(rows.missing).toEqual({ placed: 0, finished: null, gateFinished: 0, conductorFinished: 0 });
});

test('check wait is the median of submit to launch per host, and the tail reader never needs the whole file', () => {
  const from = new Date('2026-12-27T01:00:00Z'), end = new Date('2026-12-27T03:00:00Z');
  const ev = (at: string, e: string, key: string, host?: string) => ({ at: `2026-12-27T${at}:00Z`, ev: e, key, kind: 'pregate', ...(host ? { host } : {}) });
  const events = [ev('02:00', 'submitted', 'x'), ev('02:04', 'launched', 'x', 'h'), ev('02:10', 'submitted', 'y'), ev('02:12', 'launched', 'y', 'h'), ev('02:20', 'submitted', 'z'), ev('02:29', 'launched', 'z', 'h')];
  expect(checkWaitByHost(events, from, end).get('h')).toBe(4);
  expect(checkWaitByHost(events.slice(2), from, end).get('h')).toBe(5.5);   // two waits (2 and 9 min): the mean of the middle two
  const dir = mkdtempSync(join(tmpdir(), 'machine-review-tail-'));
  try {
    const file = join(dir, 'events.jsonl');
    const lines = [...Array.from({ length: 2000 }, (_, i) => JSON.stringify({ at: '2026-12-27T00:00:00Z', ev: 'placement', key: `p${i}`, pad: 'x'.repeat(200) })), ...events.map(e => JSON.stringify(e))];
    writeFileSync(file, `${lines.join('\n')}\n`);
    expect(tailEvents(file, 2048)!.map(e => e.key)).toEqual(['x', 'x', 'y', 'y', 'z', 'z']);
    expect(tailEvents(join(dir, 'absent.jsonl'), 2048)).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
