import { expect, test } from 'bun:test';
import { startRateGate } from './trigger-launch.js';

const policy = { windowSec: 60, max: 4, supervisorMax: 2, partition: true }; // 출처: #54978 regression — test-owned small window and partition.

test('an aging override leaves the grouped reserve available unless ordered shedding is active', () => {
  for (const n of [4, 5]) {
    const gate = startRateGate(policy, { load1: 0, ncpu: 1 }, () => n, () => 0);
    expect(gate.admit(true)).toBeNull();
    expect(gate.admit(false)).toContain('max=4');
    expect(gate.admit(false, true)).toContain('max=4');
  }
  const shed = startRateGate({ ...policy, shed: { load1PerCore: 1, max: 3, first: ['first'] } }, // 출처: #54978 regression — test-owned ordered shed threshold.
    { load1: 2, ncpu: 1 }, () => 3, () => 0);
  expect(shed.admit(true)).toContain('supervisor_max=2');
  const borrowing = { ...policy, capacityReserve: ['capacity'] };
  const full = startRateGate(borrowing, { load1: 0, ncpu: 1 }, () => 4, () => 0, () => 0, () => 0);
  expect(full.admit(true)).toContain('supervisor_max=2');
  const aged = startRateGate(borrowing, { load1: 0, ncpu: 1 }, () => 4, () => 0, () => 0, () => 1);
  expect(aged.admit(true)).toBeNull();
});

test('a single supervisor seat admits one priority start but not a second', () => {
  let reserved = 0;
  const gate = startRateGate({ ...policy, supervisorMax: 1, priorityReserve: ['desk'] },
    { load1: 0, ncpu: 1 }, () => reserved, () => reserved, () => reserved);
  expect(gate.admit(true, false, true)).toBeNull();
  reserved++;
  expect(gate.admit(true, false, true)).toContain('supervisor_max=1');
  expect(gate.admit(true)).toContain('supervisor_max=1');
});
