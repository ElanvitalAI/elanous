import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { idleHasWork, observeIdleKpi, readIdleCells } from '../../../fed-state/idle-kpi-live.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live-policy.js';
import { writerLeaseSilenceMin, type CellWriterLease } from '../../../nexus/cell-writer-lease.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IDLE-PROBE-8S-TIMEOUT-PROOF',
  title: 'Idle probe measures released and stalled hands within the doctor deadline',
  async run(ctx) {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE assignments (version TEXT, feature_id TEXT, owner TEXT, status TEXT);
        CREATE TABLE events (seq INTEGER PRIMARY KEY, version TEXT, feature_id TEXT, field TEXT, "to" TEXT);
        INSERT INTO assignments VALUES ('v', 'a', NULL, 'yellow');
        INSERT INTO events VALUES (1, 'v', 'a', 'writer', '{"seat":"HAND"}'), (2, 'v', 'a', 'claim', NULL);`);
      const now = new Date('2026-12-18T14:00:00Z');
      const limit = loadDoctor().policy.probe_limits?.idle;
      assert.ok(limit);
      const lease: CellWriterLease = { version: 'v', cell: 'a', seat: 'HAND', worktree: '', head: '',
        startedAt: now.toISOString(), lastReceipt: null, lastReceiptAt: null, endedAt: null };
      // Distinct historical cells trigger a full ledger rescan per cell in the regression.
      const leases: CellWriterLease[] = Array.from({ length: 12000 }, (_, i) =>
        ({ ...lease, cell: 'past-' + i, endedAt: now.toISOString() }));
      leases.push(lease, { ...lease, endedAt: now.toISOString() }, { ...lease, cell: 'b', seat: 'BUSY' });
      const started = performance.now();
      const result = await observeIdleKpi(now, async at => ({
        panes: ['HAND', 'BUSY'].map(seat => ({ seat, state: 'IDLE', sinceMs: 1 })),
        cells: readIdleCells(db), leases, nowMs: at.getTime(), leaseSilenceMin: writerLeaseSilenceMin(),
        isHand: () => true, hasWork: () => true,
      }));
      const ms = performance.now() - started;
      assert.ok(ms < limit.timeout_ms, `Idle probe took ${ms} ms (deadline ${limit.timeout_ms} ms)`);
      assert.deepEqual(result, { idleWithWork: [{ seat: 'HAND', sinceMs: 1 }],
        stalledHolders: [{ seat: 'BUSY', sinceMs: 1 }] });
      // Drive the probe through its actual classification path with a failed board read.
      // The next-work adapter would otherwise turn the failure into code 3 (no work).
      let nextCalls = 0;
      const workCtx = { active: () => [], waitFacts: () => ({}), parkFacts: () => ({}),
        crossVersionStatus: () => ({}), crossVersionStatusFailed: () => false,
        cells: () => null } as unknown as WorkNextContext;
      const boards = (() => ({ versions: ['v'] })) as unknown as typeof import('../../../kit/work-pull/board-walk-live.js').liveWorkNextBoards;
      const next = (() => { nextCalls++; return { code: 3 }; }) as unknown as typeof import('../../../kit/work-pull/board-walk-live.js').liveWorkNext;
      const failed = await observeIdleKpi(now, async at => ({ panes: [{ seat: 'HAND', state: 'IDLE', sinceMs: 1 }],
        cells: [], leases: [], nowMs: at.getTime(), isHand: () => true, hasWork: idleHasWork(workCtx, boards, next) }));
      assert.equal(failed, null, 'a failed board read must leave the probe unmeasured');
      assert.equal(nextCalls, 0, 'do not ask for work after a failed board read');
      ctx.recorder.event('idle-board-read-unmeasured', { failed, nextCalls });
      ctx.recorder.event('idle-ownership-projection', { ...result, ms, rows: leases.length });
      return { ok: true };
    } finally { db.close(); }
  },
}];
