import { expect, test } from 'bun:test';
import { runSideBySide } from './side-by-side.js';

test('limits concurrency, keeps failure, and suspends each guest', async () => {
  const slept: string[] = [];
  const result = await runSideBySide([{ guest: 'a', label: 'North' }, { guest: 'b', label: 'South' }, { guest: 'c', label: 'West' }], {
    fits: () => 2, wake: async () => true,
    work: async job => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return job.guest === 'b' ? { status: 'failed', why: 'switched off', file: null } : { status: 'done', why: 'complete', file: job.guest };
    },
    sleep: async guest => { slept.push(guest); return true; }, stopped: () => false,
  });
  expect(result.peak).toBe(2);
  expect(result.say).toBe('2 done, 1 not done: South: switched off');
  expect(result.results.map(r => [r.status, r.woke, r.slept])).toEqual([['done', true, true], ['failed', true, true], ['done', true, true]]);
  expect(slept.sort()).toEqual(['a', 'b', 'c']);
});

test('stop aborts running work and suspends the guest', async () => {
  let stopped = false;
  const slept: string[] = [];
  const result = await runSideBySide([{ guest: 'a', label: 'A' }], {
    fits: () => 1,
    wake: async () => true,
    work: async (_job, signal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve({ status: 'failed', why: 'aborted', file: null }), { once: true });
      setTimeout(() => { stopped = true; }, 5);
    }),
    sleep: async guest => { slept.push(guest); return true; },
    stopped: () => stopped,
  });
  expect(result.results[0]?.status).toBe('stopped');
  expect(slept).toEqual(['a']);
});

test('unknown capacity and suspension failure are never successful', async () => {
  const job = [{ guest: 'a', label: 'A' }];
  const ports = { fits: () => { throw Error('unavailable'); }, wake: async () => true,
    work: async () => ({ status: 'done' as const, why: 'complete', file: 'file' }), sleep: async () => false, stopped: () => false };
  const unknown = await runSideBySide(job, ports);
  expect(unknown.results[0]).toEqual({ guest: 'a', label: 'A', status: 'needs-human', why: 'No guest capacity available', file: null, woke: false, slept: false });
  const unsafe = await runSideBySide(job, { ...ports, fits: () => 1 });
  expect(unsafe.results[0]?.status).toBe('needs-human');
  expect(unsafe.results[0]?.why).toContain('Could not suspend guest');
});

test('one at a time and stopped guests never start', async () => {
  let stop = false; const started: string[] = [];
  const result = await runSideBySide([{ guest: 'a', label: 'A' }, { guest: 'b', label: 'B' }], {
    fits: () => 1, wake: async guest => { started.push(guest); return true; },
    work: async () => { stop = true; return { status: 'done', why: 'complete', file: 'file' }; },
    sleep: async () => true, stopped: () => stop,
  });
  expect(started).toEqual(['a']);
  expect(result.peak).toBe(1);
  expect(result.say).toBe('0 done, 2 not done; guests ran one at a time: A: Stopped; B: Stopped before starting');
});
