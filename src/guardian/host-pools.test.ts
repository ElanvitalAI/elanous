import { expect, test } from 'bun:test';
import { measureReviewWindow, planHostPools } from './host-pools.js';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';

const schema = loadHostTagSchema();
const fact = (host: string, tags: string[], load1: number, ncpu = 10) => ({
  host, tags, load1, ncpu, state: 'active', registryHealth: 'ready',
}) as any;

test('invalid negative load is not capacity for pool borrowing', () => {
  const plan = planHostPools([
    fact('gate', ['role:gate'], 15),
    fact('negative', ['role:hand'], -1),
    fact('measured', ['role:hand'], 1),
  ], schema);
  expect(plan.moves.map(move => `${move.kind}:${move.host}`)).toEqual(['borrow:measured']);
});

test('zero and exact load_max measurements remain available for borrowing', () => {
  const zero = planHostPools([
    fact('gate-zero', ['role:gate'], 15),
    fact('zero', ['role:hand'], 0),
    fact('busy-zero', ['role:hand'], 15),
  ], schema);
  expect(zero.moves.map(move => `${move.kind}:${move.host}`)).toEqual(['borrow:zero']);

  const cap = planHostPools([
    fact('gate-cap', ['role:gate'], 15),
    fact('at-cap', ['role:hand'], 14),
    fact('busy-cap', ['role:hand'], 15),
  ], schema);
  expect(cap.moves.map(move => `${move.kind}:${move.host}`)).toEqual(['borrow:at-cap']);
});

test('idle requires a complete window of reachable host observations', () => {
  const now = new Date('2026-12-27T03:37:00Z');
  const sample = (minutesAgo: number, load1 = 1, reachable = true) => ({ at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), load1, ncpu: 32, memAvailGb: 48, reachable });
  const samples = [sample(120), sample(90), sample(60), sample(30), sample(0)];
  expect(measureReviewWindow(samples, now, 120, 30, 0.5)).toMatchObject({ measured: true, idle: true, maxLoadPerCore: 1 / 32, minFreeMemoryGb: 48 });
  expect(measureReviewWindow([sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: false, idle: null });
  expect(measureReviewWindow([sample(120), sample(60), sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: false, idle: null });
  expect(measureReviewWindow([sample(120), sample(90), sample(60, 1, false), sample(30), sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: false, idle: null });
  expect(measureReviewWindow([sample(120), sample(90), sample(60, 24), sample(30), sample(0)], now, 120, 30, 0.5)).toMatchObject({ measured: true, idle: false });
});
