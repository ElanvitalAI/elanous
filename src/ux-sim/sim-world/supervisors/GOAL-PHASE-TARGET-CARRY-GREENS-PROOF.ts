// 12-18 replay: a later land-only decision must not erase 대표 greens on GUARDIAN's re-open.
import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveCaps, liveDeciderTargets, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-PHASE-TARGET-CARRY-GREENS-PROOF';
const minute = 60_000; // unit conversion
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Carry every decider target through automatic phase re-open',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ledger');
    const policy = livePhasePolicy();
    const base = Date.parse('2026-12-18T10:00:00.000Z');
    const put = (by: string, offset: number, targets: { land?: number; green?: number }) => {
      const now = new Date(base + offset * minute);
      const r = decideSet({ phase: 'ACCEL', ...targets, budgets: {}, by, why: by === policy.decider ? 'decision' : 'KPI-TARGET-CAPACITY', untilMs: now.getTime() + 120 * minute }, policy, standingTargets(), liveCaps(policy), now, liveDeciderTargets(root));
      if (!r.ok) throw new Error(r.error);
      appendRow(root, r.row);
      return r.row;
    };
    put(policy.decider, 0, { land: 50, green: 30 });
    put(policy.decider, 30, { land: 50 });
    const reopen = put('GUARDIAN', 75, {});
    const active = liveActive(root, base + 80 * minute, { write: false }).active;
    ctx.recorder.event('carry.greens', { targets: reopen.targets, active: active.targets });
    const ok = [reopen.targets, active.targets].every(t => t.landsPerHour === 50 && t.greensPerHour === 30);
    return ok ? { ok: true } : { ok: false, diff: `expected 50/30: ${JSON.stringify({ reopen: reopen.targets, active: active.targets })}` };
  },
}];
