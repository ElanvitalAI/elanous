import { test, expect } from 'bun:test';
import { monitorScene } from './GOAL-RTCU-MULTI-MONITOR-COORD-PROOF.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import expected from '../../worlds/expect/supervisors/goal-rtcu-multi-monitor-coord-proof.json';

test('RTCU-MULTI-MONITOR-COORD: two monitors, mixed scale, moved origin and unmapped targets', monitorScene);
test('monitor proof is registered with a pinned GREEN expectation', () => {
  const id = 'GOAL-RTCU-MULTI-MONITOR-COORD-PROOF';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
});
