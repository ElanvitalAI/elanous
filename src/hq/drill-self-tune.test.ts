// HQ-DRILL-SELF-TUNE (0.4.3 P2 · Bloom 5) —
//   - Appends weekly drill RTO rows to DRILL.tsv and produces 3-drill RTO trend line
//   - Auto-tunes lease TTL (25m -> 5m) and heartbeat (10m -> 2m) when RTO exceeds 15m target
//   - Persists reversible adjustment to tune-ledger.jsonl and verifies exact revert
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendDrillLedgerRow,
  applyDrillSelfTune,
  readDrillLedger,
  readTuneLedger,
  revertDrillSelfTune,
  summarizeDrillRtoTrend,
  type HqLeaseTuningParams,
} from './promote.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('HQ-DRILL-SELF-TUNE', () => {
  test('3 drills produce RTO trend line, auto-tune applies TTL 1500->300 & HB 600->120, and revert restores exact prior values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-drill-tune-'));
    temps.push(dir);
    const drillTsv = join(dir, 'DRILL.tsv');
    const tuneLedger = join(dir, 'tune-ledger.jsonl');

    const initialTtl = 1500; // 출처: src/hq/lease.ts (DEFAULT_TTL_SECONDS = 25m)
    const initialHb = 600; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §4 (10m heartbeat)
    let liveParams: HqLeaseTuningParams = { leaseTtlSeconds: initialTtl, heartbeatIntervalSeconds: initialHb };

    // Record 3 weekly drills exceeding the 15-minute (900s) RTO target.
    appendDrillLedgerRow(drillTsv, {
      at: '2026-11-17T05:30:00Z',
      host: 'standby-node',
      direction: 'roundtrip',
      rtoSeconds: 1680, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8 (~28m under 25m TTL)
      leaseTtlSeconds: initialTtl,
      heartbeatIntervalSeconds: initialHb,
      outcome: 'pass',
      notes: 'week-1',
    });
    appendDrillLedgerRow(drillTsv, {
      at: '2026-11-24T05:30:00Z',
      host: 'standby-node',
      direction: 'roundtrip',
      rtoSeconds: 1620, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8
      leaseTtlSeconds: initialTtl,
      heartbeatIntervalSeconds: initialHb,
      outcome: 'pass',
      notes: 'week-2',
    });
    appendDrillLedgerRow(drillTsv, {
      at: '2026-12-01T05:30:00Z',
      host: 'standby-node',
      direction: 'roundtrip',
      rtoSeconds: 1590, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8
      leaseTtlSeconds: initialTtl,
      heartbeatIntervalSeconds: initialHb,
      outcome: 'pass',
      notes: 'week-3',
    });

    const rows = readDrillLedger(drillTsv);
    expect(rows).toHaveLength(3);
    const trend = summarizeDrillRtoTrend(rows);
    expect(trend.count).toBe(3);
    expect(trend.exceededCount).toBe(3);
    expect(trend.direction).toBe('improving');
    expect(trend.summaryLine).toContain('연습 3회 RTO 추세: 1680s→1620s→1590s');
    expect(trend.summaryLine).toContain('목표 ≤900s');

    // Apply self-tune: TTL 1500s -> 300s (25m -> 5m), heartbeat 600s -> 120s (10m -> 2m).
    const applied = applyDrillSelfTune({
      drillTsvPath: drillTsv,
      tuneLedgerPath: tuneLedger,
      current: liveParams,
      now: () => new Date('2026-12-01T06:00:00Z'),
      applyParams: (next) => { liveParams = next; },
    });
    const expectedTuned: HqLeaseTuningParams = { leaseTtlSeconds: 300, heartbeatIntervalSeconds: 120 }; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §4
    const expectedInitial: HqLeaseTuningParams = { leaseTtlSeconds: initialTtl, heartbeatIntervalSeconds: initialHb };
    expect(applied.applied).toBe(true);
    expect(applied.next).toEqual(expectedTuned);
    expect(liveParams).toEqual(expectedTuned);
    expect(applied.entry?.action).toBe('apply');
    expect(applied.entry?.before).toEqual(expectedInitial);

    // Re-running with already-tuned parameters is a no-op (idempotent).
    const secondApply = applyDrillSelfTune({
      drillTsvPath: drillTsv,
      tuneLedgerPath: tuneLedger,
      current: liveParams,
    });
    expect(secondApply.applied).toBe(false);

    // Record a post-tune drill now meeting RTO <= 15m (540s = 9m).
    appendDrillLedgerRow(drillTsv, {
      at: '2026-12-08T05:30:00Z',
      host: 'standby-node',
      direction: 'roundtrip',
      rtoSeconds: 540, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8 (~9m under 5m TTL)
      leaseTtlSeconds: liveParams.leaseTtlSeconds,
      heartbeatIntervalSeconds: liveParams.heartbeatIntervalSeconds,
      outcome: 'pass',
      notes: 'week-4 post-tune',
    });
    const postTrend = summarizeDrillRtoTrend(readDrillLedger(drillTsv));
    expect(postTrend.summaryLine).toContain('1620s→1590s→540s');
    expect(postTrend.exceededCount).toBe(2);

    // Revert the applied tuning cleanly via the reversible ledger.
    const reverted = revertDrillSelfTune({
      tuneLedgerPath: tuneLedger,
      now: () => new Date('2026-12-08T06:00:00Z'),
      applyParams: (restored) => { liveParams = restored; },
    });
    expect(reverted.reverted).toBe(true);
    expect(reverted.restored).toEqual(expectedInitial);
    expect(liveParams).toEqual(expectedInitial);
    expect(readTuneLedger(tuneLedger).map((e) => e.action)).toEqual(['apply', 'revert']);

    // Second revert refuses cleanly (already reverted).
    const secondRevert = revertDrillSelfTune({ tuneLedgerPath: tuneLedger });
    expect(secondRevert.reverted).toBe(false);
  });
});
