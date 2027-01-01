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

test('unknown facts are explicitly labeled unmeasured', async () => {
  const result = await tryThree(['a', 'b', 'c'], {
    async start(way) { return { guest: way }; },
    async work(_guest, way) { return { ok: true, why: 'Ready', file: way, facts: { rows: 2, unknown: NaN, timeout: Infinity } }; },
    async ask() { return null; },
    async bring() { throw new Error('No choice'); },
    async back() { return true; },
  });
  expect(result.rows.map(row => [row.why, row.facts])).toEqual([
    ['Ready; Unmeasured: unknown, timeout', { rows: 2 }],
    ['Ready; Unmeasured: unknown, timeout', { rows: 2 }],
    ['Ready; Unmeasured: unknown, timeout', { rows: 2 }],
  ]);
});

for (const slots of [2, 3]) test(`overlaps ${slots} slots and checks room on every start`, async () => {
  let running = 0, peak = 0, reads = 0;
  const brought: string[] = [], restored: string[] = [];
  const starts: string[] = [];
  const t = performance.now();
  const result = await tryThree(['a', 'b', 'c'], {
    fits() { reads++; return slots - running; },
    async start(way) { running++; peak = Math.max(peak, running); starts.push(way); return { guest: way }; },
    async work(_guest, way) { await Bun.sleep(way === 'a' ? 110 : 100); return { ok: true, why: 'Ready', file: `${way}.csv`, facts: {} }; },
    async park() { running--; return true; },
    async wake() { running++; return true; },
    async ask() { return 1; },
    async bring(guest, file) { brought.push(`${guest}:${file}`); return file; },
    async back(guest) { restored.push(guest); return true; },
  });
  const elapsed = performance.now() - t;
  expect(peak).toBe(slots);
  expect(starts).toEqual(['a', 'b', 'c']);
  expect(result.rows.map(row => row.way)).toEqual(['a', 'b', 'c']);
  expect(brought).toEqual(['b:b.csv']);
  expect(restored).toEqual(['a', 'b', 'c']);
  expect(reads).toBeGreaterThanOrEqual(3);
  expect(elapsed).toBeGreaterThanOrEqual(slots === 2 ? 180 : 100);
  expect(elapsed).toBeLessThan(slots === 2 ? 350 : 210);
});

test('unknown capacity never starts or transfers a guest', async () => {
  let starts = 0;
  const result = await tryThree(['a', 'b', 'c'], {
    fits() { return NaN; },
    async start(way) { starts++; return { guest: way }; },
    async work() { throw Error('unexpected'); },
    async ask() { return 0; }, async bring() { throw Error('unexpected'); }, async back() { return true; },
  });
  expect(starts).toBe(0);
  expect(result.rows.map(row => row.why)).toEqual(['No guest capacity available', 'No guest capacity available', 'No guest capacity available']);
  expect(result.brought).toBeNull();
});

test('a failed suspension blocks queued starts and a failed start keeps its row', async () => {
  const started: string[] = [], restored: string[] = [];
  let running = 0;
  const result = await tryThree(['a', 'b', 'c'], {
    fits: () => 1 - running,
    async start(way) { started.push(way); if (way === 'a') throw Error('start failed'); running++; return { guest: way }; },
    async work(_guest, way) { return { ok: true, why: 'Ready', file: way, facts: {} }; },
    async park() { return false; }, async wake() { return true; },
    async ask() { return 1; }, async bring() { throw Error('unexpected'); },
    async back(guest) { restored.push(guest); return true; },
  });
  expect(started).toEqual(['a', 'b']);
  expect(result.rows.map(row => [row.way, row.ok, row.why])).toEqual([
    ['a', false, 'start failed'], ['b', false, 'Ready; Could not suspend guest'], ['c', false, 'A guest could not be suspended'],
  ]);
  expect(result.brought).toBeNull();
  expect(restored).toEqual(['b']);
});

test('midway stop skips selection and restores all started guests', async () => {
  const controller = new AbortController();
  const restored: string[] = [];
  let entered = 0, asked = 0;
  const result = await tryThree(['a', 'b', 'c'], {
    signal: controller.signal,
    fits: () => 3,
    async start(way) { return { guest: way }; },
    async work() {
      if (++entered === 3) controller.abort();
      if (!controller.signal.aborted) await new Promise<void>(resolve => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: true, why: 'Ready', file: 'not-safe', facts: {} };
    },
    async ask() { asked++; return 0; },
    async bring() { throw Error('unexpected'); },
    async back(guest) { restored.push(guest); return true; },
  });
  expect(result.rows.map(row => [row.way, row.ok, row.why, row.file])).toEqual([
    ['a', false, 'Stopped', null], ['b', false, 'Stopped', null], ['c', false, 'Stopped', null],
  ]);
  expect(asked).toBe(0);
  expect(result.brought).toBeNull();
  expect(restored).toEqual(['a', 'b', 'c']);
});

test('uncooperative work keeps cleanup pending until the worker actually stops', async () => {
  const controller = new AbortController();
  let release!: () => void;
  const stopped = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const restored: string[] = [];
  let finished = false, asked = false;
  const pending = tryThree(['a', 'b', 'c'], {
    signal: controller.signal,
    async start(way) { return { guest: way }; },
    async work() { entered(); await stopped; return { ok: true, why: 'Ready', file: 'unsafe', facts: {} }; },
    async ask() { asked = true; return 0; },
    async bring() { throw Error('unexpected'); },
    async back(guest) { restored.push(guest); return true; },
  }).then(result => { finished = true; return result; });
  await started;
  controller.abort();
  await Bun.sleep(30);
  expect(finished).toBe(false);
  expect(restored).toEqual([]);
  release();
  const result = await pending;
  expect(restored).toEqual(['a']);
  expect(result.rows.map(row => [row.way, row.ok, row.why])).toEqual([
    ['a', false, 'Stopped'], ['b', false, 'Stopped'], ['c', false, 'Stopped'],
  ]);
  expect(asked).toBe(false);
  expect(result.brought).toBeNull();
});
