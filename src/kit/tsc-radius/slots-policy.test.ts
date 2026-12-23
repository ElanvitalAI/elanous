import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { parseTscRadiusPolicy } from './index.js';
import { fileSlotPorts, loadTscRadiusPolicy, TSC_RADIUS_POLICY_PATH, withTscSlot } from './live.js';

const source = readFileSync(TSC_RADIUS_POLICY_PATH, 'utf8');
const slotsPath = join(dirname(TSC_RADIUS_POLICY_PATH), 'tsc-radius-slots.yaml');
const slots = parse(readFileSync(slotsPath, 'utf8')) as Record<string, unknown>;
const parseSlots = (overrides: Record<string, unknown>) => parseTscRadiusPolicy(source, (filename) =>
  filename === 'tsc-radius-slots.yaml'
    ? stringify({ ...slots, ...overrides })
    : readFileSync(join(dirname(TSC_RADIUS_POLICY_PATH), filename), 'utf8'));

test('strict slots policy loads mem_reserve_frac 0.25 and optional_wait_sec 30', () => {
  expect(slots.mem_reserve_frac).toBe(0.25);
  expect(slots.optional_wait_sec).toBe(30);
  const policy = loadTscRadiusPolicy();
  expect(policy.slots.memReserveFrac).toBe(0.25);
  expect(policy.slots.optionalWaitSec).toBe(30);
  expect(policy.slots.memReserveGb).toBe(16);
  expect(policy.slots.waitSec).toBe(600);
  expect(policy.slots.gbTsgo['land-full']).toBe(14);
});

test('slots reject invalid fractions, waits, and unknown keys', () => {
  for (const value of [0, -0.1, 1.01, '0.25', null, Infinity, NaN]) {
    expect(() => parseSlots({ mem_reserve_frac: value })).toThrow('invalid slots.mem_reserve_frac');
  }
  for (const value of [-1, '30', null, Infinity, NaN]) {
    expect(() => parseSlots({ optional_wait_sec: value })).toThrow('invalid slots.optional_wait_sec');
  }
  expect(() => parseSlots({ unexpected: 1 })).toThrow('unknown slots key: unexpected');
  expect(() => parseSlots({ gb: { ...(slots.gb as object), unexpected: 1 } })).toThrow('unknown slots.gb key: unexpected');
  expect(() => parseSlots({ mem_reserve_gb: 0 })).toThrow('invalid slots.mem_reserve_gb');
  expect(() => parseSlots({ mem_reserve_frac: undefined })).toThrow('invalid slots.mem_reserve_frac');
  expect(() => parseSlots({ optional_wait_sec: undefined })).toThrow('invalid slots.optional_wait_sec');
  const custom = parseSlots({ mem_reserve_frac: 0.5, optional_wait_sec: 17 });
  expect(custom.slots.memReserveFrac).toBe(0.5);
  expect(custom.slots.optionalWaitSec).toBe(17);
  expect(parseSlots({ mem_reserve_frac: 1, optional_wait_sec: 0 }).slots.optionalWaitSec).toBe(0);
});

test('SERVER-BUN-PIN: a check of the whole gate program finds room for `bun check` where tsgo is refused, and each keeps its own sizes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slot-bun-')), base = loadTscRadiusPolicy(), policy = { ...base, slots: { ...base.slots, dir } };
  try {
    // 12-23: a server with missions on it, 9 GB above the reserve
    const ports = { ...fileSlotPorts(policy.slots, () => {}, true), memory: () => ({ totalGb: 61, availableGb: 24 }) };
    const ask = (compiler: 'bun' | 'tsgo', grewGb = 0) => { let asked = 0; return withTscSlot('gate-full', 'push', () => ports.read().map(e => e.gb), () => {}, compiler, 0, { policy, ports, largestChildGb: () => asked++ ? grewGb : 0 }); };
    expect(ask('tsgo')).toMatchObject({ refused: expect.stringContaining('mem available') });
    expect(ask('bun', 5.2)).toEqual([4]);
    expect(ask('bun')).toEqual([6]);   // what the last run really took
    expect(ask('tsgo')).toMatchObject({ refused: expect.stringContaining('gate-full 16 GB') });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
