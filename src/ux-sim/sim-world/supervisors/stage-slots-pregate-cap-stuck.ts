import { loadElanLedgerPolicy, type KnobRow } from '../../../kit/elan-ledger/index.js';
import { MIN_MS } from '../../../kit/elan-ledger/policy.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { previousStage, stageDemandOf, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { gateStageSlots } from '../../../kit/stage-slots/knob.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { stageVerification } from '../../../kit/stage-slots/verify-demand.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function replayPregateRecovery() {
  const policy = liveStageSlotsPolicy();
  const elanPolicy = loadElanLedgerPolicy();
  const kinds = loadJobKinds();
  const p = policy.stages.test!;
  const start = Date.parse('2026-12-20T00:00:00Z');
  const ledger: KnobRow[] = [];
  const hosts = Array.from({ length: 11 }, (_, i) => ({ host: String(i), ok: true, why: 'ready', capacity: null, active: 0 }));
  const tick = (step: number, cap: number, ready: number, valid = true) => {
    const now = start + step * p.cooldownMin * MIN_MS;
    const at = new Date(now).toISOString();
    const head = 'a'.repeat(40);
    const jobs: Job[] = hosts.map(({ host }) => ({ schema: 1, key: host, kind: 'pregate-light', by: 'sim', status: 'queued',
      attempt: 1, params: { pr: String(Number(host) + 1), head }, submittedAt: at, queuedAt: at, updatedAt: at }));
    const available = hosts.slice(0, ready);
    const verifyStage = stageVerification(() => ({ kinds, jobs, train: [], held: () => null,
      heads: new Map(jobs.map(j => [Number(j.params.pr), valid ? head : null])),
      hosts: available.map(({ host }) => ({ host, free: 1 })) }), now);
    const demand = stageDemandOf({ now, policy, stageTable: null, deskScale: { at, lanes: [
      { lane: 'pregate', capBound: true, queued: jobs.length, room: cap, needSlots: 2 }] } });
    const { snapshot } = stageSlotsTick({ now, policy, hosts: [], testHosts: available, ghShareLeft: null, demand,
      prev: { stages: { test: { cap } } }, signalRows: [{ at, stage: 'test', cap, waiting: jobs.length, done: 0, refused: {} }] });
    return gateStageSlots({ snapshot, policy, ledger, elan: 'GUARDIAN', parent: 'OP', now: new Date(now), elanPolicy, verifyStage });
  };
  // Two flat throughput windows while dispatch room is exhausted. The lane then falls back to eight slots.
  ledger.push(...tick(0, 6, 6).rows);
  ledger.push(...tick(1, 8, 8).rows);
  const freeze = tick(2, 10, 8);
  ledger.push(...freeze.rows);
  const tied = tick(3, 8, 8);
  const stale = tick(3, 8, 11, false);
  const back = tick(3, 8, 11);
  return { frozen: freeze.held.includes('test'), tied: previousStage(tied.snapshot, 'test').cap, stale: previousStage(stale.snapshot, 'test').cap,
    recovered: previousStage(back.snapshot, 'test').cap, rows: back.rows.map(r => r.status), room: back.rows[0]?.reading?.hostRoom };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-SLOTS-PREGATE-CAP-STUCK',
  title: 'Recovered dispatch room releases a host-bound pregate freeze for a verified raise',
  async run(ctx) {
    const r = replayPregateRecovery();
    ctx.recorder.event('pregate.recovery', r);
    if (!r.frozen || r.tied !== 8 || r.stale !== 8 || r.recovered !== 10 || r.rows.join() !== 'kept,applied' || r.room !== 11)
      return simWorldFailure(JSON.stringify(r), 'pregate cap after spot recovery');
    return { ok: true };
  },
}];
