import { join } from 'node:path';
import { decideSet, parseUntil } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-PHASE-ACCEL-LONG-HOLD-PROOF', title: 'C1 C2 E1–E3 U1 · long ACCEL hold and one expiry warning',
  async run(ctx) {
    const start = new Date('2026-12-20T10:20:00Z');
    const minute = 60_000;
    const hour = 60 * minute;
    const policy = livePhasePolicy();
    const failures: string[] = [];
    for (const hours of [60 * 24, 1701]) {
      const root = join(ctx.universeRoot, String(hours));
      const untilMs = parseUntil(hours + 'h', start);
      const set = decideSet({ phase: 'ACCEL', by: policy.decider, why: 'February hold', budgets: {}, untilMs },
        policy, standingTargets(), {}, start);
      if (!set.ok) throw new Error(set.error);
      appendRow(root, set.row);
      const end = start.getTime() + Math.min(hours, 1700) * hour;
      const before = liveActive(root, end - 31 * minute);
      if (set.clamped !== (hours > 1700) || before.active.until !== new Date(end).toISOString() ||
          before.active.phase !== 'ACCEL' || before.rows.length !== 1) failures.push('C1/E2 hold ' + hours);
      const warning = end - 30 * minute;
      if (hours <= 1700) {
        if (liveActive(root, warning, { write: false }).rows.length !== 1) failures.push('read-only warning');
        const tick = liveActive(root, warning);
        if (tick.active.phase !== 'ACCEL' || tick.rows.map(r => r.type).join() !== 'desired,expiry-warning,op-card')
          failures.push('C2 warning boundary');
        liveActive(root, end - minute);
      }
      liveActive(root, end);
      const { active, rows } = liveActive(root, end + minute);
      ctx.recorder.event('phase.hold', { hours, rows, active });
      const [, decision, card] = rows;
      if (active.phase !== policy.defaultPhase || rows.map(r => r.type).join() !== 'desired,expiry-warning,op-card,expired' ||
          decision?.type !== 'expiry-warning' || decision.decision !== 'expiring' || decision.of !== set.row.id ||
          card?.type !== 'op-card' || card.at !== decision.at || Date.parse(card.at) !== (hours > 1700 ? end : warning)) {
        failures.push('C2/E3 expiry order ' + hours);
        continue;
      }
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        const mail = store.findByProvenanceKey(card.key);
        if (!mail || mail.id !== card.mailId || mail.to !== policy.decider || !mail.body.includes(new Date(end).toISOString()))
          failures.push('C2 OP delivery');
      } finally { store.close(); }
    }
    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
