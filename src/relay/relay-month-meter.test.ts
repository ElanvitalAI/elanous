/** Monthly pacing shares one allowance across connections and directions. */
import { expect, test } from 'bun:test';
import { createRelayTrafficMeter, loadRelayTrafficCap, type RelayTrafficStore } from './relay-server.js';
import { createRelayTrafficLedger } from './relay-traffic-ledger.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { enrollmentPolicy } from './enrollment-policy.js';

test('monthly settings are opt-in and malformed values leave the month limit off', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-settings-'));
  const path = join(root, 'traffic.json');
  const free = { memberBytesPerMinute: 20000000, connectionBytesPerMinute: 20000000 };
  const month = { monthBytes: 300000000, slowBytesPerSecond: 2048, slowBurstBytes: 65536, slowDayBytes: 20000000, slowestBytesPerSecond: 205 };
  try {
    writeFileSync(path, JSON.stringify({ free }), { mode: 0o600 });
    const old = loadRelayTrafficCap(path);
    expect('free' in old && old.free.monthBytes).toBeUndefined();
    writeFileSync(path, JSON.stringify({ free, pacedHostFrames: true }));
    const defaults = loadRelayTrafficCap(path);
    expect('free' in defaults && defaults.free.monthBytes).toBe(enrollmentPolicy.freeMonthlyBytes);
    expect('free' in defaults && defaults.free.slowBytesPerSecond).toBe(enrollmentPolicy.freeSlowBytesPerSecond);
    writeFileSync(path, JSON.stringify({ free: { ...free, monthBytes: 12345 }, pacedHostFrames: true }));
    const override = loadRelayTrafficCap(path);
    expect('free' in override && override.free.monthBytes).toBe(12345);
    expect('free' in override && override.free.slowBurstBytes).toBe(enrollmentPolicy.freeSlowBurstBytes);
    writeFileSync(path, JSON.stringify({ free: { ...free, ...month, slowDayBytes: 0 } }));
    const invalid = loadRelayTrafficCap(path);
    expect('free' in invalid && invalid.free.monthBytes).toBeUndefined();
    writeFileSync(path, JSON.stringify({ free: { ...free, ...month } }));
    const enabled = loadRelayTrafficCap(path);
    expect('free' in enabled && enabled.free.monthBytes).toBe(300000000);
    expect('free' in enabled && enabled.pacedHostFrames).toBe(true);
    writeFileSync(path, JSON.stringify({ mode: 'measure-only' }));
    expect(loadRelayTrafficCap(path)).toEqual({ mode: 'measure-only' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('month pacing refills, rolls over, and respects the verified tier', () => {
  let now = Date.UTC(2026, 11, 30, 15);
  let total = 100;
  let day = 0;
  const store: RelayTrafficStore = {
    combinedMonthUsage: () => total,
    slowDayUsage: () => day,
    read: () => ({ ingressBytes: 0, egressBytes: 0 }),
    charge: event => {
      total += event.bytes;
      if (event.monthlySlow) day += event.bytes;
      return { status: 'allowed', usage: { ingressBytes: 0, egressBytes: 0 } };
    },
  };
  const meter = createRelayTrafficMeter({ pacedHostFrames: true, free: {
    memberBytesPerMinute: 100000, connectionBytesPerMinute: 100000,
    monthBytes: 100, slowBytesPerSecond: 10, slowBurstBytes: 20,
    slowDayBytes: 1000, slowestBytesPerSecond: 1,
  } }, () => now, store);
  expect(meter.charge('free', 'a', 20)).toBe('allowed');
  expect(meter.charge('free', 'b', 10, 'egress')).toBe('limited');
  now += 1000;
  expect(meter.charge('free', 'b', 10, 'egress')).toBe('allowed');
  meter.setMonthLimit('paid', 'unlimited');
  expect(meter.charge('paid', 'c', 40)).toBe('allowed');
  now = Date.UTC(2026, 11, 31, 15);
  total = 0;
  day = 0;
  expect(meter.charge('free', 'a', 40)).toBe('allowed');
});

test('near notice is not sent again after the ledger is reopened', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-near-'));
  const path = join(root, 'traffic.sqlite');
  const now = () => Date.UTC(2026, 11, 1);
  const config = { pacedHostFrames: true as const, free: {
    memberBytesPerMinute: 100000, connectionBytesPerMinute: 100000,
    monthBytes: 100, slowBytesPerSecond: 10, slowBurstBytes: 20,
    slowDayBytes: 1000, slowestBytesPerSecond: 1,
  } };
  let store = createRelayTrafficLedger(path, root);
  try {
    const first = createRelayTrafficMeter(config, now, store);
    const notices: string[] = [];
    first.onNotice((_member, state) => { notices.push(state); });
    expect(first.charge('free', 'a', 80)).toBe('allowed');
    expect(notices).toEqual(['near']);
    store.close();
    store = createRelayTrafficLedger(path, root);
    const second = createRelayTrafficMeter(config, now, store);
    second.onNotice((_member, state) => { notices.push(state); });
    expect(second.charge('free', 'b', 1)).toBe('allowed');
    expect(notices).toEqual(['near']);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the slow-day allowance is exhausted at the exact boundary', () => {
  let now = Date.UTC(2026, 11, 1);
  let dayBytes = 0;
  const store: RelayTrafficStore = {
    combinedMonthUsage: () => 100,
    slowDayUsage: () => dayBytes,
    read: () => ({ ingressBytes: 0, egressBytes: 0 }),
    charge: event => {
      if (event.monthlySlow) dayBytes += event.bytes;
      return { status: 'allowed', usage: { ingressBytes: 0, egressBytes: 0 } };
    },
  };
  // source: 내부 문서 `nexus-backend-in-a-box` — fixture exercises the two pacing rates.
  const meter = createRelayTrafficMeter({ pacedHostFrames: true, free: {
    memberBytesPerMinute: 100000, connectionBytesPerMinute: 100000,
    monthBytes: 100, slowBytesPerSecond: 10, slowBurstBytes: 20,
    slowDayBytes: 20, slowestBytesPerSecond: 1,
  } }, () => now, store);
  expect(meter.charge('free', 'a', 20)).toBe('allowed');
  expect(dayBytes).toBe(20);
  now += 1000;
  expect(meter.charge('free', 'a', 2)).toBe('limited');
  expect(meter.charge('free', 'a', 1)).toBe('allowed');
});

test('slow-day rate persists and a temporary ledger failure does not refuse traffic', () => {
  let now = Date.UTC(2026, 11, 1);
  let dayBytes = 21;
  let fail = false;
  let recorded = 0;
  const store: RelayTrafficStore = {
    combinedMonthUsage: () => 100 + recorded,
    slowDayUsage: () => dayBytes,
    read: () => ({ ingressBytes: 0, egressBytes: 0 }),
    charge: event => {
      if (fail) throw new Error('unavailable');
      recorded += event.bytes;
      if (event.monthlySlow) dayBytes += event.bytes;
      return { status: 'allowed', usage: { ingressBytes: 0, egressBytes: 0 } };
    },
  };
  const meter = createRelayTrafficMeter({ pacedHostFrames: true, free: {
    memberBytesPerMinute: 100000, connectionBytesPerMinute: 100000,
    monthBytes: 100, slowBytesPerSecond: 10, slowBurstBytes: 20,
    slowDayBytes: 20, slowestBytesPerSecond: 1,
  } }, () => now, store);
  expect(meter.charge('free', 'a', 20)).toBe('allowed');
  now += 1000;
  expect(meter.charge('free', 'a', 2)).toBe('limited');
  fail = true;
  expect(meter.charge('free', 'a', 1)).toBe('allowed');
  fail = false;
  now += 1000;
  expect(meter.charge('free', 'a', 1)).toBe('allowed');
  expect(recorded).toBe(22);
});

test('a locked ledger does not block and deferred bytes are written after recovery', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-locked-'));
  const path = join(root, 'ledger.sqlite');
  const ledger = createRelayTrafficLedger(path, root);
  const meter = createRelayTrafficMeter({ pacedHostFrames: true, free: {
    memberBytesPerMinute: 100000, connectionBytesPerMinute: 100000,
    monthBytes: 1000, slowBytesPerSecond: 10, slowBurstBytes: 20,
    slowDayBytes: 1000, slowestBytesPerSecond: 1,
  } }, () => Date.UTC(2026, 11, 1), ledger);
  const locked = new Database(path);
  try {
    expect(meter.charge('free', 'a', 1)).toBe('allowed');
    locked.exec('BEGIN IMMEDIATE');
    const started = Date.now();
    expect(meter.charge('free', 'a', 2)).toBe('allowed');
    expect(Date.now() - started).toBeLessThan(500); // 출처: 내부 문서 `FREE-MEMBERSHIP` §1
    locked.exec('ROLLBACK');
    meter.flushDeferred();
    expect(ledger.monthUsage('free', 2026, 12).ingressBytes).toBe(3);
    expect(meter.charge('free', 'a', 3)).toBe('allowed');
    expect(ledger.monthUsage('free', 2026, 12).ingressBytes).toBe(6);
  } finally { locked.close(); ledger.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a frame larger than the burst reserves refills without enlarging the allowance', () => {
  let now = Date.UTC(2026, 11, 1);
  const ledger: RelayTrafficStore = {
    combinedMonthUsage: () => 100,
    slowDayUsage: () => 0,
    read: () => ({ ingressBytes: 0, egressBytes: 0 }),
    charge: () => ({ status: 'allowed', usage: { ingressBytes: 0, egressBytes: 0 } }),
  };
  const meter = createRelayTrafficMeter({ pacedHostFrames: true, free: {
    memberBytesPerMinute: 100000, connectionBytesPerMinute: 100000,
    monthBytes: 100, slowBytesPerSecond: 10, slowBurstBytes: 20,
    slowDayBytes: 1000, slowestBytesPerSecond: 1,
  } }, () => now, ledger);
  expect(meter.charge('free', 'a', 40)).toBe('limited');
  now += 1000;
  expect(meter.charge('free', 'a', 40)).toBe('limited');
  now += 1000;
  expect(meter.charge('free', 'a', 40)).toBe('allowed');
  expect(meter.charge('free', 'b', 1)).toBe('limited');
  now += 1000;
  expect(meter.charge('free', 'b', 10)).toBe('allowed');
});

test('monthly slow bytes do not use text and bulk shares', () => {
  const events: Array<{ event: Parameters<RelayTrafficStore['charge']>[0]; textLimit?: number }> = [];
  const ledger: RelayTrafficStore = {
    combinedMonthUsage: () => 100,
    slowDayUsage: () => 0,
    read: () => ({ ingressBytes: 0, egressBytes: 0 }),
    charge: (event, _memberLimit, _connectionLimit, textLimit) => {
      events.push({ event, textLimit });
      return { status: 'allowed', usage: { ingressBytes: 0, egressBytes: 0 } };
    },
  };
  const meter = createRelayTrafficMeter({ pacedHostFrames: true, free: {
    memberBytesPerMinute: 6000, connectionBytesPerMinute: 6000,
    monthBytes: 100, slowBytesPerSecond: 100, slowBurstBytes: 2000,
    slowDayBytes: 10000, slowestBytesPerSecond: 10,
  } }, () => Date.UTC(2026, 11, 1), ledger);
  expect(meter.charge('free', 'a', 1000, 'ingress', 'text')).toBe('allowed');
  expect(events[0]?.textLimit).toBeUndefined();
  expect(events[0]?.event.trafficClass).toBeUndefined();
  expect(events[0]?.event.monthlySlow).toBe(true);
});
