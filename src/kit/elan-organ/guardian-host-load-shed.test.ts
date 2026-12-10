import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { activeHolds } from '../res-organs/index.js';
import {
  runGuardianHostLoadShedTick,
  type GuardianHostLoadShedActionRecord,
  type GuardianHostLoadShedReceipt,
} from './guardian-host-load-shed.js';

const NOW_MS = Date.UTC(2026, 11, 8, 8, 0, 0);
const guardianYaml = parse(readFileSync(new URL('../../../graphs/loop-agents/guardian/agent.yaml', import.meta.url), 'utf8')) as {
  policies?: { host_load_per_cpu_max?: number };
};
const MAX_LOAD_PER_CPU = guardianYaml.policies?.host_load_per_cpu_max ?? 1.0;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('GUARDIAN-ORGANS-FOUR-3: runGuardianHostLoadShedTick', () => {
  test('sheds an overloaded host (load/ncpu > 1.0) via res-organs hold and emits action + fire-receipt in one tick', () => {
    const resRoot = mkdtempSync(join(tmpdir(), 'guardian-load-shed-'));
    dirs.push(resRoot);
    const actions: GuardianHostLoadShedActionRecord[] = [];
    const receipts: GuardianHostLoadShedReceipt[] = [];

    const result = runGuardianHostLoadShedTick(
      {
        hosts: [
          { host: 'worker-hot', load1: 12, ncpu: 8, reachable: true },
          { host: 'worker-boundary', load1: 8, ncpu: 8, reachable: true },
          { host: 'worker-cool', load1: 2, ncpu: 8, reachable: true },
        ],
        nowMs: NOW_MS,
        maxLoadPerCpu: MAX_LOAD_PER_CPU,
        holdMin: 15,
        resRoot,
      },
      {
        recordAction: (entry) => { actions.push(entry); },
        recordReceipt: (entry) => { receipts.push(entry); },
      },
    );

    expect(result.shedHosts).toEqual(['worker-hot']);
    expect(result.refusedHosts).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(actions.map((a) => [a.action, a.host, a.ok, a.ratio])).toEqual([['host-load-shed', 'worker-hot', true, 1.5]]);
    expect(receipts.map((r) => [r.action, r.target, r.cause, r.ok])).toEqual([['host-load-shed', 'worker-hot', 'host-overload', true]]);
    expect(existsSync(join(resRoot, 'holds.json'))).toBe(true);
    expect(activeHolds(resRoot, NOW_MS).has('worker-hot')).toBe(true);
    expect(activeHolds(resRoot, NOW_MS).has('worker-boundary')).toBe(false);
  });

  test('enforces never_auto fence and isolates action/receipt write failures', () => {
    const sheds: string[] = [];
    const result = runGuardianHostLoadShedTick(
      {
        hosts: [
          { host: 'protected-host', load1: 16, ncpu: 8 },
          { host: 'unreachable-host', load1: 20, ncpu: 8, reachable: false },
          { host: 'zero-cpu-host', load1: 4, ncpu: 0 },
        ],
        nowMs: NOW_MS,
        maxLoadPerCpu: MAX_LOAD_PER_CPU,
        holdMin: 15,
        neverAutoHosts: new Set(['protected-host']),
      },
      {
        shedHost: ({ host }) => {
          sheds.push(host);
          return { ok: true, line: `held ${host}` };
        },
        recordAction: () => { throw new Error('action store full'); },
        recordReceipt: () => { throw new Error('receipt log read-only'); },
      },
    );

    expect(sheds).toEqual([]);
    expect(result.shedHosts).toEqual([]);
    expect(result.refusedHosts).toEqual(['protected-host']);
    expect(result.skippedHosts).toEqual(['unreachable-host', 'zero-cpu-host']);
    expect(result.failures).toEqual([
      'action-record:protected-host:action store full',
      'receipt-record:protected-host:receipt log read-only',
    ]);
  });

  test('skips hosts already covered by an active hold and captures shed port failures', () => {
    const actions: GuardianHostLoadShedActionRecord[] = [];
    const receipts: GuardianHostLoadShedReceipt[] = [];
    const result = runGuardianHostLoadShedTick(
      {
        hosts: [
          { host: 'already-held', load1: 14, ncpu: 8 },
          { host: 'shed-fails', load1: 10, ncpu: 8 },
        ],
        nowMs: NOW_MS,
        maxLoadPerCpu: MAX_LOAD_PER_CPU,
        holdMin: 15,
        activeHolds: new Map([['already-held', { host: 'already-held', until: new Date(NOW_MS + 60_000).toISOString(), why: 'existing hold', by: 'GUARDIAN', at: new Date(NOW_MS).toISOString() }]]),
      },
      {
        shedHost: () => ({ ok: false, line: 'hold ledger locked' }),
        recordAction: (entry) => { actions.push(entry); },
        recordReceipt: (entry) => { receipts.push(entry); },
      },
    );

    expect(result.skippedHosts).toEqual(['already-held']);
    expect(result.shedHosts).toEqual([]);
    expect(result.refusedHosts).toEqual(['shed-fails']);
    expect(actions.map((a) => [a.host, a.ok, a.line])).toEqual([['shed-fails', false, 'hold ledger locked']]);
    expect(receipts.map((r) => [r.target, r.ok])).toEqual([['shed-fails', false]]);
  });
});
