// GATE-DESK-TICK-SUBTHREAD-TIMEOUT · GATE-DESK-CAPACITY-LINE-STALE — the `eln job capacity` desk line carries its age and the tick's
// step timings, so a line left by a dead tick never reads as the present (12-18: «room 1» stood 30+ min while 13 pregates ran).
import { expect, test } from 'bun:test';
import { deskCapacityLine } from './live.js';

const at = '2026-12-18T05:22:00.000Z';
const lanes = [{ lane: 'pregate', queued: 27, oldestAgeMin: 30, estMin: 4, targetMin: 10, running: 13, room: 1, needSlots: 2, over: true, empty: false, held: 0, action: 'up' }] as never;

test('the line shows how old it is and the tick steps', () => {
  const line = deskCapacityLine({ at, lanes, budget: { limitSec: 30, usedSec: 80.5, phasesSec: { jobs: 0.4, room: 78.9, plan: 1.2 } } }, Date.parse(at) + 34 * 60_000); // 출처: #47937 fixture — the 12-18 live tick (30 s budget · 80.5 s used) read 34 min later
  expect(line).toContain('(34분 전 · 틱 80.5s/30s (jobs 0.4s · room 78.9s · plan 1.2s))');
  expect(line).toContain('pregate 줄 27 · room 1 · 실행 13');
});

test('an old report without timings still carries its age · no tick yet · an unreadable time', () => {
  expect(deskCapacityLine({ at, lanes, budget: { limitSec: 30, usedSec: 5 } }, Date.parse(at))).toContain('(0분 전 · 틱 5s/30s)'); // 출처: #47937 fixture — a report from before step timings (budget only)
  expect(deskCapacityLine({ at, lanes }, Date.parse(at) + 90_000)).toMatch(/^desk \S+ \(2분 전\): pregate/u);
  expect(deskCapacityLine(null, 0)).toBe('desk: no tick yet');
  expect(deskCapacityLine({ at: 'x', lanes }, 0)).toContain('(시각 불명)');
});
