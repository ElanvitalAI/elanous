import { join } from 'node:path';
import { decideSet, type PhaseRow } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, phasePolicies, readRows, standingTargets } from '../../../kit/op-phase/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

/** PHASE-ACCEL-EXPIRY-SILENT: inject an expired ACCEL window and read the gate ceiling through the
 *  same read path GATE-DESK and JUDGE-BUTLER use. Repair off (ELANOUS_PHASE_EXPIRY_SILENT=1) drops
 *  27→8 and 12→8 with no decision row (RED). Repair on records expiry-warning + expired, then the
 *  ceilings are the NORMAL numbers. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHASE-ACCEL-EXPIRY-SILENT', title: 'C1 E1 U1 · ACCEL expiry writes a decision row before the ceilings drop',
  async run(ctx) {
    const start = new Date('2026-12-20T10:00:00Z');
    const minute = 60_000;
    const untilMs = start.getTime() + 120 * minute;
    const policy = livePhasePolicy();
    const root = join(ctx.universeRoot, 'phase');
    const set = decideSet({ phase: 'ACCEL', by: policy.decider, why: 'expiry silent repro', budgets: { or_usd_day: 300 }, land: 20, green: 10, untilMs },
      policy, standingTargets(), liveCaps(policy), start);
    if (!set.ok) return { ok: false, diff: set.error };
    appendRow(root, set.row);
    const during = phasePolicies('GATE-DESK', null, root, start.getTime() + minute);
    const judgeDuring = phasePolicies('JUDGE-BUTLER', null, root, start.getTime() + minute);
    const past = start.getTime() + 121 * minute;
    const previous = process.env.ELANOUS_PHASE_EXPIRY_SILENT;
    process.env.ELANOUS_PHASE_EXPIRY_SILENT = '1';
    let quietGate = -1;
    let quietRows = 0;
    try {
      quietGate = phasePolicies('GATE-DESK', null, root, past).scale_slots_max ?? -1;
      quietRows = readRows(root).filter(r => r.type === 'expired' || r.type === 'expiry-warning').length;
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_PHASE_EXPIRY_SILENT;
      else process.env.ELANOUS_PHASE_EXPIRY_SILENT = previous;
    }
    const gate = phasePolicies('GATE-DESK', null, root, past);
    const judge = phasePolicies('JUDGE-BUTLER', null, root, past);
    const rows = readRows(root);
    ctx.recorder.event('phase.expiry', { during, gate, judge, rows });
    const failures: string[] = [];
    if (during.scale_slots_max !== 27 || judgeDuring.scale_max_parallel !== 12) failures.push('ACCEL ceilings');
    if (quietGate !== 8 || quietRows !== 0) failures.push('repair-off not silent');
    if (gate.scale_slots_max !== 8 || judge.scale_max_parallel !== 8) failures.push('NORMAL ceilings');
    if (rows.filter(r => r.type === 'expired').length !== 1 || !rows.some(r => r.type === 'expiry-warning')) failures.push('decision rows');
    const card = rows.find((r): r is Extract<PhaseRow, { type: 'op-card' }> => r.type === 'op-card');
    if (!card || card.mailId === null) failures.push('op-card mailId');
    else {
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        const mail = store.findByProvenanceKey(card.key);
        if (!mail || mail.id !== card.mailId || mail.to !== policy.decider || !mail.body.includes(new Date(untilMs).toISOString())) {
          failures.push('OP mail delivery');
        }
      } finally { store.close(); }
    }
    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
