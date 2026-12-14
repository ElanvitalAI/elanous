import { expect, test } from 'bun:test';
import { capacityOrder } from './land-check-hosts.js';

const pol = { minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15, minMemAvailGb: 12 }; // 출처: #42361 capacity policy fixture.
const now = Date.parse('2026-12-13T12:00:00Z');
const at = '2026-12-13T12:00:00Z';
const facts = [
  { host: 'busy', ncpu: 32, load1: 29, loadAt: at, memAvailGb: 80, health: 'healthy' },
  { host: 'room', ncpu: 32, load1: 2, loadAt: at, memAvailGb: 20, health: 'healthy' },
  { host: 'short', ncpu: 32, load1: 30, loadAt: at, memAvailGb: 3, health: 'healthy' },
  { host: 'hq', ncpu: 32, load1: 1, loadAt: at, hq: true },
  { host: 'sick', ncpu: 32, load1: 1, loadAt: at, health: 'unhealthy' },
  { host: 'reserved', ncpu: 32, load1: 1, loadAt: at, health: 'reserved' },
];
test('busy lane remains last; short RAM and ineligible hosts are excluded', () => {
  expect(capacityOrder(['busy', 'short', 'hq', 'sick', 'reserved', 'room'], 'busy', facts, pol, now)).toEqual(['room', 'busy']);
  expect(capacityOrder(['short'], 'short', facts, pol, now)).toEqual([]);
  expect(capacityOrder(['sick', 'reserved', 'hq'], undefined, facts, pol, now)).toEqual([]);
});
