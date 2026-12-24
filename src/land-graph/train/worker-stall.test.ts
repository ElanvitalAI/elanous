import { expect, test } from 'bun:test';
import { during, stallAt, watchStalls } from './worker-stall.js';

test('a timer that comes in time says nothing; a late one says how late, and what was at work', async () => {
  const now = Date.now();
  expect(stallAt(now, now + 5_100, 5_000, 60_000)).toBeNull();
  let end!: () => void; const open = during('the check after a landing', () => new Promise<void>(r => { end = r; }));
  await during('reading the PRs in line', () => 1);
  expect(stallAt(now, Date.now() + 70_000, 5_000, 60_000)).toEqual({ event: 'train.worker-stood-still', ms: expect.any(Number), during: expect.arrayContaining(['the check after a landing', 'reading the PRs in line']) as never });
  end(); await open;
  stallAt(Date.now(), Date.now() + 1, 5_000, 60_000);   // the finished steps are forgotten with the next look
  expect(stallAt(Date.now() + 10, Date.now() + 70_000, 5_000, 60_000)!.during).toEqual([]);
});

test('a step that computes without a pause is named by the timer that could not come', async () => {
  const rows: Record<string, unknown>[] = [], stop = watchStalls(row => rows.push(row), 5, 60);
  await during('a long sum', () => { const from = Date.now(); while (Date.now() - from < 120) { /* no pause */ } });
  await new Promise(r => setTimeout(r, 20)); stop();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ event: 'train.worker-stood-still', during: ['a long sum'] });
});
