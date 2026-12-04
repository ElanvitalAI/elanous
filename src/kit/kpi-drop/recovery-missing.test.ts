import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kpiDropIncidentIo, kpiDropOpen, liveKpiDropPolicy, syncKpiDrop } from './live.js';
import type { TpRow } from './index.js';

test('missing or incomplete readings cannot resolve a KPI incident; measured recovery can', () => {
  const root = mkdtempSync(join(tmpdir(), 'kpi-recovery-missing-'));
  try {
    const policy = liveKpiDropPolicy();
    const io = kpiDropIncidentIo(root, policy.mailPriority, () => 1);
    const targets = { landsPerH: 20, greensPerH: 10 };
    const now = new Date('2026-12-02T12:30:00Z');
    const row = (lands: number | null, greens: number | null): TpRow => ({ at: now.toISOString(), lands, greens });
    const run = (rows: TpRow[]) => syncKpiDrop(root, { slots: null, idleHands: null }, now, { policy, targets, io, rows, refusals: [] });
    expect(run([row(6, 1), row(6, 1)])).toBe('opened');
    for (const rows of [[], [row(null, null)], [row(15, null)], [row(null, 8)], [row(6, 8)]]) {
      expect(run(rows)).toBe('none');
      expect(kpiDropOpen(root)?.open).toBe(true);
    }
    expect(run([row(15, 8)])).toBe('resolved');
    expect(kpiDropOpen(root)?.open).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
