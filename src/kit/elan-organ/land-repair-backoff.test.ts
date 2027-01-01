import { expect, test } from 'bun:test';
import { landRepairLaneLever, type LandRow, type LandRepairPorts } from './rx-levers-bodies.js';

const at = '2026-12-27T13:50:00.000Z';
const until = '2026-12-27T13:51:00.000Z';
const backoff = (pr: number, extra: Partial<LandRow> = {}): LandRow => ({ at, until, pr, head: '', event: 'train.loop-backoff', ...extra });
const ports = (rows: LandRow[]): LandRepairPorts => ({
  ledger: () => [], train: () => rows, repairRows: () => [], excluded: () => new Map(), wake: () => [],
  writeWake: () => { throw new Error('unexpected wake'); }, churnClasses: [],
});

test('repair failure reports only in-window queue backoffs for the requested PRs', () => {
  const rows = [backoff(201), backoff(202), backoff(203, { at: '2026-12-27T13:52:00.000Z' }), backoff(204, { synthetic: true }), backoff(205, { until: 'invalid' })];
  const lever = landRepairLaneLever(ports(rows), [201, 203, 204, 205]);
  const before = lever({} as never, new Date('2026-12-27T13:50:59.999Z'));
  expect(before.ok).toBe(false);
  expect(before.why).toContain('queue backoff reported: #201');
  expect(before.why).not.toContain('#202');
  expect(before.why).not.toContain('#203');
  expect(before.why).not.toContain('#204');
  expect(before.why).not.toContain('#205');
  expect(lever({} as never, new Date(until)).why).not.toContain('queue backoff reported:');
  expect(landRepairLaneLever(ports([]))({} as never, new Date(at)).ok).toBe(false);
});
