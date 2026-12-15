import { LaneWakeLedger, loadLanePolicy, type LaneInput } from '../../../kit/lane-triage/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BLOCKED-WAKE-EVENTS',
  title: 'Blocked lane wake events are deduplicated, jittered and capped',
  async run(ctx) {
    const policy = loadLanePolicy();
    if (!policy) return { ok: false, reason: 'Missing lane policy', diff: 'lane policy unavailable' };
    const ledger = new LaneWakeLedger(policy, ctx.random);
    const door: LaneInput = { kind: 'cell', paths: [], door: { reason: 'receipt', fp: 'sim-door', since: '2026-12-11' } };
    const waiting: LaneInput = { kind: 'cell', paths: [], waitingOn: { kind: 'review', ref: 'sim-review' } };
    ledger.block('door', door, 0);
    for (let i = 0; i < 45; i++) ledger.block(`cell-${i}`, waiting, 0);
    const event = { id: 'receipt', item: 'door', kind: 'receipt' as const };
    const accepted = ledger.event(event, 0);
    const duplicate = ledger.event(event, 0);
    const first = ledger.tick(0);
    const batches = [];
    for (let i = 0; i < 45; i++) batches.push(ledger.tick(policy.jitterMs));
    const total = batches.flat().filter(row => row.id !== 'door');
    const ok = accepted && !duplicate && first.length === 1 && first[0]?.id === 'door'
      && first[0]?.verdict.lane === 'blocked'
      && total.length === 45 && new Set(total.map(row => row.id)).size === 45
      && batches.every(batch => batch.length <= policy.releaseMax)
      && total.every(row => row.event.kind === 'clock' && row.verdict.lane === 'blocked');
    ctx.recorder.event('lane.wake', { accepted, duplicate, first, batchSizes: batches.map(b => b.length), total: total.length, cap: policy.releaseMax, jitterMs: policy.jitterMs });
    return ok ? { ok: true } : { ok: false, reason: 'Wake contract failed', diff: JSON.stringify({ first, total: total.length }) };
  },
}];
