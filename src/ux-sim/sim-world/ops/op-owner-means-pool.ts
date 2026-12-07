import { classifyIdleLive } from '../../../fed-state/idle-live.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { boardOf } from '../../../op-world/op-world.js';
import { boardLens } from '../../../op-world/world-lens.js';
import { poolCandidates } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-OWNER-MEANS-POOL-AMBIGUOUS',
  title: 'OP pool ownership remains stable when pull readiness changes',
  async run(ctx) {
    const now = new Date('2026-12-07T00:00:00Z');
    const cell = { id: 'SIM-OP-POOL', title: 'Implement pool fixture', status: 'yellow' as const, owner: 'OP',
      updatedAt: now.toISOString(), doneCriterion: 'Fixture is green' };
    const seat = 'SIM-HAND';
    const nowMs = now.getTime();
    const policy = loadPullPolicy();
    for (const writer of ['SIM-WRITER', undefined]) {
      const candidates = poolCandidates([cell], {
        seat, scope: 'OP', nowMs, scopeOf: () => 'OP', isCoordinator: owner => owner === 'OP',
        isJudge: () => false, lastActiveMs: () => undefined, priorityOrder: [], skills: [],
        policy, liveWriter: () => writer,
      });
      const idle = classifyIdleLive({
        panes: [{ seat, state: 'IDLE', sinceMs: nowMs }], cells: [{ ...cell, writer: writer ?? null }], leases: [],
        nowMs, isHand: id => id === seat, hasWork: () => candidates.some(candidate => candidate.cell.id === cell.id),
      });
      const cardPool = boardLens('0.4.7', [cell], now).opPool;
      const worldPool = boardOf([cell], now).board.opPool;
      const idleWithWork = idle?.idleWithWork.length;
      const expected = writer ? 0 : 1;
      ctx.recorder.event(writer ? 'op-pool.writer-active' : 'op-pool.writer-released', { cardPool, worldPool, idleWithWork });
      if (cardPool !== 1 || worldPool !== 1 || idleWithWork !== expected) {
        return { ok: false, reason: 'Pool ownership and pull readiness diverged from the fixture',
          diff: `Pool counts ${cardPool}/${worldPool} (expected 1/1), idle with work ${idleWithWork} (expected ${expected})` };
      }
    }
    return { ok: true };
  },
}];
