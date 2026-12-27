import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CORE_LOOP_IDS,
  coreLoopBeatPath,
  detectInstalledCoreLoops,
  loadWatchdogPlanePolicy,
  parseWatchdogPlanePolicy,
  readCoreLoopBeat,
  recordCoreLoopBeat,
  sweepWatchdogPlane,
  watchdogAlertsPath,
} from './index.js';
import { beat, judgeWatchers, readBeats } from '../heartbeat/index.js';

const temps: string[] = [];
function tempRoot(prefix = 'watchdog-plane-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const T0 = Date.parse('2026-12-09T12:00:00.000Z');
const atMin = (min: number): Date => new Date(T0 + min * 60_000);

describe('watchdog-plane', () => {
  test('policy YAML loads defaults and all 6 canonical core loops', () => {
    const policy = loadWatchdogPlanePolicy();
    expect(policy.version).toBe(1);
    expect([...CORE_LOOP_IDS]).toEqual(['trigger-tick', 'train-serve', 'els', 'nexus', 'gate-desk', 'review-loop']);
    expect(policy.loops['trigger-tick'].staleAfterMin).toBe(6);
    expect(policy.loops['train-serve'].staleAfterMin).toBe(10);
    expect(() => parseWatchdogPlanePolicy('version: 2\n')).toThrow();
  });

  test('C1: monitors all 6 core loops via isolated files without creating or opening any shared SQLite DB', async () => {
    const stateRoot = tempRoot();
    // Pre-populate corrupt/unopenable placeholder shared DB files — watchdog-plane must ignore them completely.
    mkdirSync(join(stateRoot, 'msg'), { recursive: true });
    writeFileSync(join(stateRoot, 'msg', 'messages.db'), 'not-a-sqlite-db');
    writeFileSync(join(stateRoot, 'graph-trigger-registry.db'), 'locked-corrupt-db');

    for (const loopId of CORE_LOOP_IDS) {
      recordCoreLoopBeat(loopId, { stateRoot, at: atMin(0), saw: 1 });
      expect(existsSync(coreLoopBeatPath(stateRoot, loopId))).toBe(true);
    }

    // All 6 healthy at T0 + 4m
    const healthy = await sweepWatchdogPlane({ stateRoot, now: atMin(4) });
    expect(healthy.sharedDbUsed).toBe(false);
    expect(healthy.summary).toEqual({
      ok: 6,
      recovered: 0,
      stale: 0,
      unknown: 0,
      notInstalled: 0,
      woke: 0,
      alerted: 0,
    });

    // At T0 + 11m: every core loop is past SLA (6m for trigger-tick, 10m for the other 5).
    // Even if `nexus` emits an errored beat at +9m, its lastOkAt stays at 0m -> dead-man trips!
    recordCoreLoopBeat('nexus', { stateRoot, at: atMin(9), saw: 0, err: 'database is locked' });
    const woke: string[] = [];
    const alerted: string[] = [];
    const staleSweep = await sweepWatchdogPlane({
      stateRoot,
      now: atMin(11),
      wake: async (loop) => {
        woke.push(loop);
        return { ok: true, detail: 'restarted' };
      },
      onAlert: (alert) => { alerted.push(alert.loop); },
    });

    expect(staleSweep.sharedDbUsed).toBe(false);
    expect(staleSweep.summary).toEqual({
      ok: 0,
      recovered: 0,
      stale: 6,
      unknown: 0,
      notInstalled: 0,
      woke: 6,
      alerted: 6,
    });
    expect(woke.sort()).toEqual([...CORE_LOOP_IDS].sort());
    expect(alerted.sort()).toEqual([...CORE_LOOP_IDS].sort());
    expect(staleSweep.loops.find((l) => l.loop === 'nexus')?.lastError).toBe('database is locked');
    expect(existsSync(watchdogAlertsPath(stateRoot))).toBe(true);

    // Recover one loop (`trigger-tick`) cleanly at +12m
    recordCoreLoopBeat('trigger-tick', { stateRoot, at: atMin(12), saw: 5 });
    const rec = await sweepWatchdogPlane({ stateRoot, now: atMin(12), loops: ['trigger-tick'] });
    expect(rec.loops[0]).toMatchObject({ loop: 'trigger-tick', status: 'recovered', woke: false, alerted: true });
  });

  test('fail-closed on unreadable beat file when installed', async () => {
    const stateRoot = tempRoot();
    recordCoreLoopBeat('els', { stateRoot, at: atMin(0), saw: 1 });
    writeFileSync(coreLoopBeatPath(stateRoot, 'els'), '{broken json');
    expect(readCoreLoopBeat(stateRoot, 'els')).toBeUndefined();

    const res = await sweepWatchdogPlane({ stateRoot, now: atMin(1), installed: ['els'], loops: ['els'] });
    expect(res.summary).toEqual({ ok: 0, recovered: 0, stale: 0, unknown: 1, notInstalled: 0, woke: 0, alerted: 1 });
    expect(res.loops[0]?.status).toBe('unknown');
  });

  test('E1: out-of-condition inputs preserve main behavior without wakes, alerts, or legacy watcher changes', async () => {
    const stateRoot = tempRoot();
    // 1. Unknown loop name is rejected without modifying disk state
    expect(() => recordCoreLoopBeat('non-existent-loop', { stateRoot, at: atMin(0) })).toThrow();
    expect(detectInstalledCoreLoops(stateRoot).size).toBe(0);

    // 2. Uninstalled loops in a bare universe do not trigger dead-man wakes or alerts
    let wokeCount = 0;
    const out = await sweepWatchdogPlane({
      stateRoot,
      now: atMin(60),
      wake: async () => { wokeCount += 1; return { ok: true }; },
    });
    expect(out.summary).toEqual({
      ok: 0,
      recovered: 0,
      stale: 0,
      unknown: 0,
      notInstalled: 6,
      woke: 0,
      alerted: 0,
    });
    expect(wokeCount).toBe(0);
    expect(existsSync(watchdogAlertsPath(stateRoot))).toBe(false);

    // 3. Existing `heartbeat` ledger + `judgeWatchers` behavior stays identical
    beat('custom-watcher', { root: stateRoot, saw: 2, everyMin: 5, now: atMin(0) });
    const legacy = judgeWatchers(readBeats(join(stateRoot, 'watchers', 'beats.jsonl')), atMin(2));
    expect(legacy).toHaveLength(1);
    expect(legacy[0]?.status).toBe('OK');
  });
});
