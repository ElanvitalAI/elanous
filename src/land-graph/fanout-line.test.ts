import { expect, test } from 'bun:test';
import { runFanoutLine } from './fanout-line.js';

test('fanout line bounds global and carrier concurrency and retains input order', async () => {
  let active = 0;
  let peakActive = 0;
  const targets = Array.from({ length: 10 }, (_, index) => ({
    target: `pc-${index}`,
    carrier: index < 5 ? 'a' : 'b',
    run: async () => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active -= 1;
      return index;
    },
  }));
  const result = await runFanoutLine(targets, { limit: 2, timeoutMs: 100 });
  expect(peakActive).toBe(2);
  expect(result.map(row => row.value)).toEqual([...Array(10).keys()]);
  expect(result.every(row => row.status === 'completed')).toBe(true);
});

test('fanout line stops running work, restores it, and marks queued work not started', async () => {
  const controller = new AbortController();
  const restored: string[] = [];
  const targets = Array.from({ length: 5 }, (_, index) => ({
    target: `pc-${index}`,
    carrier: 'a',
    run: async (signal?: AbortSignal) => {
      if (index < 2) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { index };
    },
    stop: () => {},
    restore: () => { restored.push(`pc-${index}`); return { ok: true, state: 'stopped' }; },
  }));
  const running = runFanoutLine(targets, { limit: 2, timeoutMs: 1000, signal: controller.signal });
  await new Promise(resolve => setTimeout(resolve, 5));
  controller.abort();
  const result = await running;
  expect(result).toHaveLength(5);
  expect(result.slice(2).every(row => row.status === 'not started')).toBe(true);
  expect(result.slice(0, 2).every(row => row.restore?.ok === true)).toBe(true);
  expect(restored).toEqual(expect.arrayContaining(['pc-0', 'pc-1']));
});

test('fanout line turns a hanging target into did not answer and pins restore failure', async () => {
  const timeout = await runFanoutLine([{ target: 'hang', run: () => new Promise(() => {}), timeoutMs: 5 }], { limit: 1, timeoutMs: 100 });
  expect(timeout[0]).toMatchObject({ status: 'did not answer' });
  const restore = await runFanoutLine([{ target: 'bad-restore', run: async () => 'ok', restore: () => ({ ok: false, state: 'running' }) }], { limit: 1, timeoutMs: 100 });
  expect(restore[0]).toMatchObject({ status: 'restore failed', restore: { ok: false, state: 'running' } });
});
