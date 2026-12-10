import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SlotKind } from './index.js';
import { loadTscRadiusPolicy, withTscSlot } from './live.js';
import { effectiveReserveGb, type SlotEntry, type SlotPorts } from './slot-ledger.js';

const dir = mkdtempSync(join(tmpdir(), 'tsc-slot-live-'));
const old = { ...process.env };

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
    process.env = old;
    rmSync(dir, { recursive: true, force: true });
  }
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
  } finally { process.env = old; rmSync(path, { force: true }); }
});

describe('fake-port live-slot matrix (TSC-SLOT-FAILFAST-3)', () => {
  const policy = loadTscRadiusPolicy();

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
