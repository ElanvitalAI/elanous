// 12-19 13:17 KST — two raises, flat throughput. Change the evidence at verify_at only.
import { isDeepStrictEqual } from 'node:util';
import { loadElanLedgerPolicy, type KnobRow } from '../../../kit/elan-ledger/index.js';
import { MIN_MS } from '../../../kit/elan-ledger/policy.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { StageSlotsSnapshot } from '../../../kit/stage-slots/index.js';
import { gateStageSlots } from '../../../kit/stage-slots/knob.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { stageVerification } from '../../../kit/stage-slots/verify-demand.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const start = Date.parse('2026-12-19T13:17:00+09:00');
const current = 'a'.repeat(40);
const old = 'b'.repeat(40);
const at = new Date(start).toISOString();
const job = (pr: number, head = current): Job => ({
  schema: 1, key: String(pr), by: 'sim', kind: 'pregate-light', status: 'queued', attempt: 1,
  params: { pr: String(pr), head }, submittedAt: at, updatedAt: at, queuedAt: at,
});

export function replayGuardian() {
  const policy = liveStageSlotsPolicy();
  const elanPolicy = loadElanLedgerPolicy();
  const kinds = loadJobKinds();
  const heads = new Map([1, 2, 3, 4, 5, 6].map(pr => [pr, current] as const));
  const train = [{ pr: 3, note: 'parked: repair-lane head=' + current }];
  const invalid: Job[] = [job(1, old), { ...job(2), status: 'cancelled' }, job(3),
    { ...job(4), cancellation: { by: 'sim' } }, { ...job(5), queuedAt: new Date(0).toISOString() }];
  const run = (jobs: Job[], extra: number, throughput = true) => {
    const ledger: KnobRow[] = [];
    const observed: unknown[] = [];
    for (const step of [0, 1, 2]) {
      const now = new Date(start + step * policy.stages.test!.cooldownMin * MIN_MS);
      const prev = policy.stages.test!.floor + step;
      const snapshot: StageSlotsSnapshot = { at: now.toISOString(), line: '', stages: {
        test: { prev, cap: prev + 1, queueDepth: jobs.length, ...(throughput ? { doneInWindow: 0 } : {}), why: 'pending' },
      } as unknown as StageSlotsSnapshot['stages'] };
      const verifyStage = stageVerification(() => ({
        jobs, heads, train, kinds, held: () => null, hosts: [{ host: 'fixture', free: prev + extra }],
      }), now.getTime());
      const g = gateStageSlots({ snapshot, policy, ledger, elan: 'GUARDIAN', parent: 'OP', now, elanPolicy, verifyStage });
      ledger.push(...g.rows);
      if (step) observed.push([g.rows.map(r => r.status), g.rows[0]?.reading?.demand,
        g.rows[0]?.status === 'kept' ? g.rows[0].why : null, g.held, g.escalations.length]);
    }
    return observed;
  };
  return { empty: run([], 0), stale: run([job(1, old), job(2, old)], 0), invalid: run(invalid, 0),
    mixed: run([...heads.keys()].map(pr => job(pr, pr === 6 ? current : old)), 0, false),
    cap: run([...invalid, job(6)], 1), tie: run([job(6)], 0), host: run([job(6)], -1) };
}

// Replay old overlapping ledger rows and an outage using the actual gate.
function reviewCases() {
  const base = liveStageSlotsPolicy();
  const policy = { ...base, stages: { ...base.stages, test: { ...base.stages.test!, floor: 1 } } };
  const elanPolicy = loadElanLedgerPolicy();
  const atMinute = (minutes: number) => new Date(start + minutes * MIN_MS);
  const snapshot = (prev: number, cap: number, queue?: number): StageSlotsSnapshot => ({
    at: atMinute(0).toISOString(), line: '', stages: { test: { wired: true, prev, cap, doneInWindow: 0,
      ...(queue === undefined ? {} : { queueDepth: queue }), lastGoodCap: cap } } as never,
  });
  const gate = (snap: StageSlotsSnapshot, ledger: KnobRow[], minute: number, available = true, actions: string[] = []) => {
    let attempts = 0;
    return gateStageSlots({ snapshot: snap, ledger, policy, elan: 'GUARDIAN', parent: 'OP', now: atMinute(minute), elanPolicy, actions,
      // Verification fails, while a later baseline read can recover in the same tick.
      verifyStage: (_stage, cap) => !available && attempts++ === 0 ? null : { demand: 6, hostRoom: 1, capRoom: cap } });
  };
  const first = gate(snapshot(1, 3, 6), [], 0).rows[0]!;
  const second = gate(snapshot(3, 5, 6), [], 10).rows[0]!;
  let reads = 0;
  const overlap = gateStageSlots({ snapshot: snapshot(5, 5, 6), ledger: [first, second], policy, elan: 'GUARDIAN', parent: 'OP', now: atMinute(30), elanPolicy,
    verifyStage: () => { reads++; return { demand: 6, hostRoom: 1, capRoom: 5 }; } });
  const ledger: KnobRow[] = [first];
  const outage = [10, 20].map(minute => { const g = gate(snapshot(3, 5, 6), ledger, minute, false); ledger.push(...g.rows); return [g.rows.length, (g.snapshot.stages.test as {cap: number}).cap]; });
  const recovery = gate(snapshot(3, 5, 6), ledger, 30);
  const tail = gate(snapshot(3, 5, 6), [first], 10).rows;
  const previous = [first, ...tail];
  const missing = ['stage', 'queueDepth'].map(kind => {
    const actions: string[] = [];
    const snap = kind === 'stage' ? { ...snapshot(5, 5, 6), stages: {} as StageSlotsSnapshot['stages'] } : snapshot(5, 5);
    const g = gate(snap, previous, 20, true, actions);
    const restored = gate(snapshot(5, 5, 6), previous, 30);
    return [g.rows.length, actions, restored.rows.map(r => r.status)];
  });
  return { overlap: [reads, overlap.rows.map(r => [r.id === first.id ? 'first' : 'second', r.status]), overlap.rows[0]?.why?.includes(second.id), overlap.escalations.length],
    outage, recovery: [recovery.rows.map(r => r.status), recovery.escalations.length], missing };
}

const kept = (demand: number, why: string) => [['kept', 'applied'], demand, why, [], 0];
const quiet = Array(2).fill(kept(0, 'unmeasured-no-demand'));
const frozen = [[['reverted', 'applied'], 1, null, [], 0], [['reverted', 'frozen'], 1, null, ['test'], 1]];
export const expectedGuardian = { empty: quiet, stale: quiet, invalid: quiet,
  mixed: [[[], undefined, null, [], 0], [[], undefined, null, [], 0]], cap: Array(2).fill(kept(1, 'cap-bound')), tie: frozen, host: frozen };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-KNOB-NOEFFECT-FALSE-FREEZE-PROOF',
  title: 'Guardian verifies stage caps against runnable jobs and free dispatch room',
  async run(ctx) {
    const cases = reviewCases();
    const expectedCases = { overlap: [1, [['first', 'kept'], ['second', 'reverted']], true, 0], outage: [[0, 3], [0, 3]], recovery: [['reverted', 'applied'], 0], missing: [[0, ['knob test verification unavailable: missing stage'], ['reverted', 'frozen']], [0, ['knob test verification unavailable: missing queueDepth'], ['reverted', 'frozen']]] };
    if (!isDeepStrictEqual(cases, expectedCases)) return simWorldFailure(JSON.stringify(cases), JSON.stringify(expectedCases));
    const observed = replayGuardian();
    ctx.recorder.event('guardian.knob.verify', observed);
    if (!isDeepStrictEqual(observed, expectedGuardian)) return simWorldFailure(JSON.stringify(observed), 'stage cap verification');
    return { ok: true };
  },
}];
