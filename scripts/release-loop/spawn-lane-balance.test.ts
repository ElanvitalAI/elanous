import { expect, test } from 'bun:test';
import { GATE_SPAWN_LANE_FILES, planGateSpawnSeparatedShards } from './spawn-lane';

test('balances the mixed spawn and regular lanes within 1.3 of the mean', () => {
  const spawn = GATE_SPAWN_LANE_FILES.slice(0, 6);
  const regular = Array.from({ length: 12 }, (_, i) => `test/ordinary-${i}.test.ts`);
  const durations = new Map([...spawn.map(f => [f, 1] as const), ...regular.map(f => [f, 3] as const)]);
  const plan = planGateSpawnSeparatedShards([...spawn, ...regular], durations, 6);
  expect(plan.shards).toHaveLength(6);
  expect(Math.max(...plan.shards.map(s => s.plannedSeconds))).toBeLessThanOrEqual(9.1);
  expect(plan.shards.flatMap(s => s.files).sort()).toEqual([...spawn, ...regular].sort());
});
