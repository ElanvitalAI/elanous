import { expect, test } from 'bun:test';
import { tryThree } from './try-three';

test('works all ways, picks one file, then restores every guest', async () => {
  const calls: string[] = [];
  const result = await tryThree(['a', 'b', 'c'], {
    async start(way) { calls.push(`start:${way}`); return { guest: `g-${way}` }; },
    async work(guest, way) { calls.push(`work:${guest}`); return { ok: true, why: 'Ready', file: `${way}.csv`, facts: { rows: 2 } }; },
    async ask(rows) { calls.push(`ask:${rows.length}`); return 1; },
    async bring(guest, file) { calls.push(`bring:${guest}:${file}`); return 'chosen.csv'; },
    async back(guest) { calls.push(`back:${guest}`); return true; },
  });
  expect(result).toEqual({ rows: [
    { guest: 'g-a', way: 'a', ok: true, why: 'Ready', file: 'a.csv', facts: { rows: 2 } },
    { guest: 'g-b', way: 'b', ok: true, why: 'Ready', file: 'b.csv', facts: { rows: 2 } },
    { guest: 'g-c', way: 'c', ok: true, why: 'Ready', file: 'c.csv', facts: { rows: 2 } },
  ], picked: 1, brought: 'chosen.csv', notBack: [] });
  expect(calls).toEqual(['start:a', 'work:g-a', 'start:b', 'work:g-b', 'start:c', 'work:g-c', 'ask:3', 'bring:g-b:b.csv', 'back:g-a', 'back:g-b', 'back:g-c']);
});

test('closed card, failed work and failed restore are not success', async () => {
  let brought = 0;
  const result = await tryThree(['a', 'b', 'c'], {
    async start(way) { return { guest: way }; },
    async work(_guest, way) { if (way === 'b') throw new Error('Work failed'); return { ok: true, why: 'Ready', file: way, facts: {} }; },
    async ask() { throw new Error('Window closed'); },
    async bring() { brought++; return 'unexpected'; },
    async back(guest) { return guest !== 'c'; },
  });
  expect(result.rows[1]).toEqual({ guest: 'b', way: 'b', ok: false, why: 'Work failed', file: null, facts: {} });
  expect(result.picked).toBeNull();
  expect(result.brought).toBeNull();
  expect(result.notBack).toEqual(['c']);
  expect(brought).toBe(0);
});
