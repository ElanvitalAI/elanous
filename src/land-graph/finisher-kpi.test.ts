// LAND-FINISHER-CONCURRENCY-KNOB ① — the two KPIs a finisher cap change is read against (finisher-kpi.ts).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { batchKpiOf, finisherKpiPath, kpiOf, readBatchKpi, recordFinisherKpi } from './finisher-kpi.js';
import type { FinishOutcome } from './finisher.js';

const o = (kind: FinishOutcome['kind'], state: FinishOutcome['state'], why = '', cached?: true): FinishOutcome => ({ pr: 1, head: 'h', kind, state, why, ...(cached ? { cached } : {}) });

describe('finisher KPIs', () => {
  test('a batch row counts the work it did and what a cap turned away (cached · author · host busy are neither)', () => {
    const row = batchKpiOf([
      o('pregate', 'queued', 'pregate --light launched'), o('refresh', 'resolving', 'LLM capsule'), o('refresh', 'refreshed', 'merged'),
      o('autofix', 'fixed', 'pushed'), o('refresh', 'conflict', 'semantic'),
      o('pregate', 'busy', 'finisher 3/3 running'), o('refresh', 'busy', 'finisher 3/3 resolving'), o('refresh', 'busy', 'refresh cap this tick'),
      o('autofix', 'busy', 'autofix cap this tick'),
      o('pregate', 'busy', 'launch failed: no host'), o('refresh', 'busy', 'smart-merge hand-busy: x'), o('autofix', 'author-active', 'quiet < 30 min'),
      o('pregate', 'pass', 'same-head receipt on file', true),
    ], '2026-12-14T17:14:00Z');
    expect(row).toEqual({ at: '2026-12-14T17:14:00Z', done: 5, busy: 4, refreshBusy: 2 });
  });
  test('per hour over the window · nothing in the window = null (unmeasured, never 0) · torn lines skipped', () => {
    const now = Date.parse('2026-12-14T18:00:00Z');
    const rows = [
      { at: '2026-12-14T16:30:00Z', done: 9, busy: 9, refreshBusy: 9 },   // outside the 60-min window
      { at: '2026-12-14T17:10:00Z', done: 3, busy: 3, refreshBusy: 3 },
      { at: '2026-12-14T17:40:00Z', done: 6, busy: 0, refreshBusy: 0 },
    ];
    expect(kpiOf(rows, now, 60)).toEqual({ finisher_batch_done_per_h: 9, refresh_busy_skips: 3 });
    expect(kpiOf(rows, now, 30)).toEqual({ finisher_batch_done_per_h: 12, refresh_busy_skips: 0 });
    expect(kpiOf([], now, 60)).toEqual({ finisher_batch_done_per_h: null, refresh_busy_skips: null });
    const root = mkdtempSync(join(tmpdir(), 'lf-kpi-'));
    try {
      recordFinisherKpi(root, [o('pregate', 'queued')], new Date('2026-12-14T17:50:00Z'));
      writeFileSync(finisherKpiPath(root), `${readBatchKpi(root).map(r => JSON.stringify(r)).join('\n')}\n{"at":torn\n`);
      expect(readBatchKpi(root)).toHaveLength(1);
      expect(recordFinisherKpi(root, null, new Date(now))).toEqual({ finisher_batch_done_per_h: 1, refresh_busy_skips: 0 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
