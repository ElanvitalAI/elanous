import { expect, test } from 'bun:test';
import { CAPACITY_EVENT_SEEDS, replayCapacitySeed } from './land-capacity-events.js';

test('the pack names the three capacity seeds', () => {
  expect([...CAPACITY_EVENT_SEEDS]).toEqual(['rising-ready', 'falling-load', 'refusal-recovery']);
});

test('rising ready count and age grow the land cap', () => {
  const trace = replayCapacitySeed('rising-ready');
  expect(trace.ready).toEqual([4, 8, 12]);
  expect(trace.ageMaxMin).toEqual([10, 20, 30]);
  expect(trace.caps[0]).toBe(1);
  expect(trace.caps.at(-1)!).toBeGreaterThan(1); // 출처: #44159 rising-ready seed — the fixture starts at cap 1
  expect(trace.deltas.some((d) => d > 0)).toBe(true);
});

test('falling load keeps the raised cap while the queue drains', () => {
  const trace = replayCapacitySeed('falling-load');
  expect(trace.ready).toEqual([6, 3, 0]);
  expect(trace.ageMaxMin).toEqual([25, 12, 0]);
  expect(trace.caps).toEqual([6, 6, 6]);
  expect(trace.deltas.every((d) => d === 0)).toBe(true);
});

test('conflict refusals shrink the cap, then a clean window grows it again', () => {
  const trace = replayCapacitySeed('refusal-recovery');
  expect(trace.caps[0]).toBeLessThan(8); // 출처: #44159 refusal-recovery seed — the fixture starts at cap 8
  expect(trace.caps[2]).toBeLessThan(trace.caps[0]!); // 출처: #44159 refusal-recovery seed — still below the first window
  const low = Math.min(...trace.caps.slice(0, 3));
  expect(trace.caps.at(-1)!).toBeGreaterThan(low);
  expect(trace.deltas.slice(0, 3).some((d) => d < 0)).toBe(true);
  expect(trace.deltas.at(-1)!).toBeGreaterThan(0); // 출처: #44159 refusal-recovery seed — the clean window grows the cap
});
