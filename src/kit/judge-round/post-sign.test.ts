import { expect, test } from 'bun:test';
import { budget } from '../tick-clock/index.js';
import { runPostSignSteps } from './post-sign.js';

test('post-sign steps share the remaining wall and carry a step that no longer fits', async () => {
  let now = 0;
  const progress: Array<[string, boolean]> = [];
  const clock = budget('wall', { wall: 5 }, { clock: () => now, startedMs: 0 });
  const out = await runPostSignSteps([
    { name: 'mail', run: () => { now += 4_000; return 'mail'; } },
    { name: 'notes', run: () => { now += 100; return 'notes'; } },
  ], clock, { reserveMs: 1_000, now: () => now, progress: (name, _seconds, carried) => progress.push([name, carried]) });
  expect(out.values.get('mail')).toBe('mail');
  expect(out.carried).toEqual(['notes']);
  expect(out.timings.mail).toEqual({ seconds: 4, carried: false });
  expect(progress).toEqual([['mail', false], ['notes', true]]);
});

test('carried post-sign work is first in the next round and ordinary order remains stable', async () => {
  let now = 0;
  const order: string[] = [];
  const make = () => budget('wall', { wall: 10 }, { clock: () => now, startedMs: now });
  const step = (name: string) => ({ name, run: () => { order.push(name); now += 100; } });
  await runPostSignSteps([step('mail'), step('notes')], make(), { now: () => now });
  expect(order).toEqual(['mail', 'notes']);
  order.length = 0;
  await runPostSignSteps([step('mail'), step('notes')], make(), { carry: ['notes'], now: () => now });
  expect(order).toEqual(['notes', 'mail']);
});
