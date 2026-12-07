// Done when: a hand holding an active work (WIP) lease on a cell is never reported idle — not in the hand
// pool view, not in pickPoolHand, not in the steward matching table (idle KPI · assign rows) — and returns
// to idle and assignment eligibility once the lease is released with no other blocker.
import { activeWipSeats, acquireLease, cellWriterLeasePath, fileLeaseStore, releaseLease } from '../../../nexus/cell-writer-lease.js';
import { buildHandPool, pickPoolHand } from '../../../seat/hand-pool.js';
import { buildMatchingTable } from '../../../resource-opt/matching-table.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEAT-POOL-IDLE-IGNORES-WIP',
  title: 'An active work lease keeps a hand out of idle until release',
  async run(ctx) {
    const now = Date.parse('2026-12-06T12:00:00Z');
    const silenceMin = 45; // Source: work-pull.yaml writer.lease_min
    const store = fileLeaseStore(cellWriterLeasePath(ctx.universeRoot));
    const cells = [
      { id: 'HELD', title: 'Held', status: 'yellow', owner: 'SPACE', updatedAt: '2026-12-06T12:00:00Z' } as const,
      { id: 'NEXT', title: 'Next', status: 'yellow', updatedAt: '2026-12-06T12:00:00Z' } as const,
    ];
    const panes = [{ seat: 'HAND-A', state: 'IDLE', since: now - 60_000 }, { seat: 'HAND-B', state: 'IDLE', since: now }];
    const acquire = { version: '0.4.8', cell: 'HELD', seat: 'HAND-A', worktree: ctx.universeRoot, head: 'fake', nowMs: now };
    if (!acquireLease(store, acquire, silenceMin).ok) return { ok: false, reason: 'lease setup failed', diff: 'lease setup failed' };
    const observe = () => {
      // The real reader the live hand pool and the steward gather call before any idle classification.
      const wipLeaseSeats = activeWipSeats(store.read(), now, silenceMin);
      const pool = buildHandPool({ now, seats: new Set(['HAND-A', 'HAND-B']), ladder: { hq: 'HQ', parentOf: () => 'SPACE', depthOf: () => 3 },
        cells, history: [], panes: new Map(panes.map((p) => [p.seat, p])), wipLeaseSeats, writerWindowMs: 3_600_000 });
      const table = buildMatchingTable({ now, version: '0.4.8', hqSeat: 'HQ', panes, cells, wipLeaseSeats, writerWindowMs: 3_600_000,
        prs: [], greenLanes: [], judgeQueue: [] });
      return { state: pool.find((p) => p.seat === 'HAND-A')?.state, pick: pickPoolHand(pool, 'SPACE')?.seat, idle: table.summary.idle,
        assigned: table.rows.filter((r) => r.kind === 'assign').map((r) => r.seat) };
    };
    const live = observe();
    releaseLease(store, { version: acquire.version, cell: acquire.cell, seat: acquire.seat, nowMs: now });
    if (activeWipSeats(store.read(), now, silenceMin).size !== 0) return { ok: false, reason: 'lease release failed', diff: 'lease release failed' };
    const released = observe();
    ctx.recorder.event('lease-observations', { live, released });
    if (live.state !== 'working' || live.pick !== 'HAND-B' || live.idle !== 1 || JSON.stringify(live.assigned) !== '["HAND-B"]'
      || released.state !== 'idle' || released.pick !== 'HAND-A' || released.idle !== 2 || JSON.stringify(released.assigned) !== '["HAND-A"]') {
      return { ok: false, reason: 'lease idle classification mismatch', diff: JSON.stringify({ live, released }) };
    }
    return { ok: true };
  },
}];
