import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SlotKind } from './index.js';
import { loadTscRadiusPolicy, withTscSlot, withTscSlotAsync } from './live.js';
import { effectiveReserveGb, type SlotEntry, type SlotPorts } from './slot-ledger.js';

const dir = mkdtempSync(join(tmpdir(), 'tsc-slot-live-'));
const savedEnv = {
  ELANOUS_TSC_SLOTS: process.env.ELANOUS_TSC_SLOTS,
  ELANOUS_TSC_SLOT_DIR: process.env.ELANOUS_TSC_SLOT_DIR,
  ELANOUS_TSC_RADIUS_POLICY: process.env.ELANOUS_TSC_RADIUS_POLICY,
};
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function makeFakePorts(mem: { totalGb: number; availableGb: number }, initialEntries: SlotEntry[] = []): {
  ports: SlotPorts;
  state: { entries: SlotEntry[]; now: number; sleeps: number[]; logs: string[] };
} {
  const state = { entries: [...initialEntries], locked: false, now: 0, sleeps: [] as number[], logs: [] as string[] };
  const ports: SlotPorts = {
    now: () => state.now,
    alive: () => true,
    memory: () => mem,
    lock: () => (state.locked ? false : (state.locked = true)),
    unlock: () => { state.locked = false; },
    read: () => [...state.entries],
    write: (entries) => { state.entries = [...entries]; },
    sleep: (ms) => { state.sleeps.push(ms); state.now += ms; },
    log: (line) => { state.logs.push(line); },
  };
  return { ports, state };
}

test('unreadable policy and malformed ledger refuse rather than launch', () => {
  try {
    process.env.ELANOUS_TSC_SLOTS = '1';
    process.env.ELANOUS_TSC_SLOT_DIR = dir;
    process.env.ELANOUS_TSC_RADIUS_POLICY = join(dir, 'missing-policy');
    let ran = false;
    const body = () => { ran = true; return 0; };
    expect(withTscSlot('land-full', 'test', body, () => {})).toHaveProperty('refused');
    delete process.env.ELANOUS_TSC_RADIUS_POLICY;
    for (const content of ['{', '{}', '[{"pid":1}]', '[{"id":"x","pid":1,"owner":"x","kind":"land-full","gb":-1,"startedAt":1}]']) {
      writeFileSync(join(dir, 'ledger.json'), content);
      expect(withTscSlot('land-full', 'test', body, () => {})).toHaveProperty('refused');
      expect(readFileSync(join(dir, 'ledger.json'), 'utf8')).toBe(content);
    }
    expect(ran).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('async body failure is not a ledger refusal and its slot is released for retry', async () => {
  const policy = loadTscRadiusPolicy();
  const { ports, state } = makeFakePorts({ totalGb: 128, availableGb: 128 });
  const failure = new Error('build failed');
  const run = (body: () => Promise<number>) => withTscSlotAsync('pwa-env', 'web-build', body, ports.log, 'bun', 0, { policy, ports, reservationGb: 8, lane: 'web-build', server: 'test-host' });
  await expect(run(async () => { throw failure; })).rejects.toBe(failure);
  expect(state.entries).toEqual([]);
  expect(state.logs.some(line => line.includes('ledger-error'))).toBe(false);
  expect(await run(async () => 7)).toBe(7);
  expect(state.entries).toEqual([]);
});

test('web build acquisition and release receipts keep the same job type', async () => {
  const policy = loadTscRadiusPolicy();
  const { ports, state } = makeFakePorts({ totalGb: 128, availableGb: 128 });
  const receipts: { state: string; jobType: string }[] = [];
  ports.heavyReceipt = receipt => receipts.push(receipt);
  const result = await withTscSlotAsync('pwa-env', 'web-build', async () => 0, ports.log, 'bun', 0, { policy, ports, reservationGb: 8, lane: 'web-build', server: 'test-host' });
  expect(result).toBe(0);
  expect(state.entries).toEqual([]);
  expect(receipts.map(({ state, jobType }) => ({ state, jobType }))).toEqual([
    { state: 'acquired', jobType: 'web-build' },
    { state: 'released', jobType: 'web-build' },
  ]);
});

test('ledger path errors do not enter body', () => {
  const path = join(tmpdir(), `tsc-slot-file-${process.pid}`);
  writeFileSync(path, 'not a directory');
  try {
    process.env.ELANOUS_TSC_SLOTS = '1';
    process.env.ELANOUS_TSC_SLOT_DIR = path;
    let ran = false;
    expect(withTscSlot('land-full', 'test', () => { ran = true; }, () => {})).toHaveProperty('refused');
    expect(ran).toBe(false);
  } finally { rmSync(path, { force: true }); }
});

test('eight-core host refuses a second full type check until the first releases', () => {
  const policy = loadTscRadiusPolicy();
  const { ports } = makeFakePorts({ totalGb: 128, availableGb: 128 });
  Object.assign(ports, { cores: () => 8 });
  let secondRan = false;
  const result = withTscSlot('gate-full', 'first', () =>
    withTscSlot('land-full', 'second', () => { secondRan = true; }, () => {}, 'tsgo', 0, { policy, ports, reservationGb: 14 }),
  () => {}, 'tsgo', 0, { policy, ports, reservationGb: 14 });
  expect(secondRan).toBe(false);
  expect(result).toEqual({ refused: 'no-free-slot: full type check already running on 8-core host' });
  expect(ports.read()).toEqual([]);
});

test('full-check restriction does not serialize a 16-core host', () => {
  const policy = loadTscRadiusPolicy();
  const { ports } = makeFakePorts({ totalGb: 128, availableGb: 128 });
  Object.assign(ports, { cores: () => 16 });
  let secondRan = false;
  withTscSlot('gate-full', 'first', () =>
    withTscSlot('land-full', 'second', () => { secondRan = true; }, () => {}, 'tsgo', 0, { policy, ports, reservationGb: 14 }),
  () => {}, 'tsgo', 0, { policy, ports, reservationGb: 14 });
  expect(secondRan).toBe(true);
  expect(ports.read()).toEqual([]);
});

describe('fake-port live-slot matrix (TSC-SLOT-FAILFAST-3)', () => {
  const sizeDir = mkdtempSync(join(tmpdir(), 'tsc-slot-sizes-'));
  const policy = loadTscRadiusPolicy();
  // Fake ledger ports do not isolate the real measured-size files.
  policy.slots.dir = sizeDir;
  afterAll(() => rmSync(sizeDir, { recursive: true, force: true }));

  test('effective reserve min(mem_reserve_gb, totalGb * mem_reserve_frac) and unchanged 16 GB on 64/128 GB hosts', () => {
    expect(effectiveReserveGb({ totalGb: 30, availableGb: 29 }, policy.slots)).toBe(7.5);
    expect(effectiveReserveGb({ totalGb: 64, availableGb: 60 }, policy.slots)).toBe(16);
    expect(effectiveReserveGb({ totalGb: 128, availableGb: 120 }, policy.slots)).toBe(16);

    for (const hostTotalGb of [64, 128]) {
      // 20 GB available - 16 GB reserve = 4 GB < 6 GB affected -> refused; 22 GB available -> 6 GB free -> acquired.
      const low = makeFakePorts({ totalGb: hostTotalGb, availableGb: 20 });
      let ranLow = false;
      const refused = withTscSlot('affected', `host-${hostTotalGb}`, () => { ranLow = true; return 1; }, () => {}, 'tsc', 5, { policy, ports: low.ports });
      expect(ranLow).toBe(false);
      expect(refused).toEqual({ refused: `no-free-slot: mem available 20 GB − 16 reserve < affected 6 GB` });

      const ok = makeFakePorts({ totalGb: hostTotalGb, availableGb: 22 });
      const result = withTscSlot('affected', `host-${hostTotalGb}`, () => 'ran', () => {}, 'tsc', 5, { policy, ports: ok.ports });
      expect(result).toBe('ran');
      expect(ok.state.entries).toEqual([]);
      expect(ok.state.sleeps).toEqual([]);
    }
  });

  test('acquires land-full at 14 GB (tsgo) on a 30 GB host without waiting and releases cleanly', () => {
    const { ports, state } = makeFakePorts({ totalGb: 30, availableGb: 29 });
    let activeInsideBody: SlotEntry[] = [];
    const res = withTscSlot('land-full', 'dts-emit:spot30', () => {
      activeInsideBody = ports.read();
      return { ok: true };
    }, ports.log, 'tsgo', 'required', { policy, ports });
    expect(res).toEqual({ ok: true });
    expect(activeInsideBody).toHaveLength(1);
    expect(activeInsideBody[0]).toMatchObject({ kind: 'land-full', gb: 14, owner: 'dts-emit:spot30' });
    expect(state.entries).toEqual([]);
    expect(state.sleeps).toEqual([]);
    expect(state.logs).toEqual(['TSC_SLOT acquired kind=land-full owner=dts-emit:spot30 land-full 14 GB · 14/22 GB waited=0s']);
  });

  test.each([
    ['required', 'required', 0],
    ['optional', 'optional', 0],
    ['numeric override', 12, 0],
  ] as const)('immediate never-fits refusal without queuing (%s)', (_label, waitMode, expectedSleepCalls) => {
    const { ports, state } = makeFakePorts({ totalGb: 30, availableGb: 30 });
    let ran = false;
    const res = withTscSlot('gate-full', 'pregate:spot30', () => { ran = true; return 'unexpected'; }, ports.log, 'tsc', waitMode, { policy, ports });
    expect(ran).toBe(false);
    expect(res).toEqual({ refused: 'never-fits: gate-full 27 GB > 22 GB (MemTotal 30 − reserve 7.5)' });
    expect(state.sleeps).toHaveLength(expectedSleepCalls);
    expect(state.now).toBe(0);
    expect(state.logs[0]).toContain('reason=never-fits');
  });

  test.each([
    ['optional', 'optional', 30_000],
    ['numeric wait override (10s)', 10, 10_000],
    ['required', 'required', 600_000],
  ] as readonly [string, 'required' | 'optional' | number, number][])('wait override %s bounds full-ledger queue to %ims', (_label, waitMode, expectedWaitMs) => {
    const holder = (pid: number, kind: SlotKind, gb: number): SlotEntry => ({ id: `e${pid}`, pid, kind, gb, startedAt: 0, owner: `o${pid}` });
    const fullLedger = [holder(1, 'gate-full', 27), holder(2, 'land-full', 14)];
    const { ports, state } = makeFakePorts({ totalGb: 64, availableGb: 30 }, fullLedger);
    let ran = false;
    const res = withTscSlot('land-full', 'wait-test', () => { ran = true; return 1; }, ports.log, 'tsgo', waitMode, { policy, ports });
    expect(ran).toBe(false);
    expect(res).toEqual({ refused: 'no-free-slot: ledger full: 2 running ≈ 41 GB + land-full 14 GB > 48 GB' });
    expect(state.now).toBe(expectedWaitMs);
    expect(state.logs.at(-1)).toContain('reason=no-free-slot');
  });
});

test('withTscSlotAsync honors ELANOUS_TSC_SLOTS=0 without touching policy or ledger', async () => {
  process.env.ELANOUS_TSC_SLOTS = '0';
  process.env.ELANOUS_TSC_RADIUS_POLICY = join(dir, 'missing-policy');
  const result = await withTscSlotAsync('pwa-env', 'unit-test', async () => 42);
  expect(result).toBe(42);
});
