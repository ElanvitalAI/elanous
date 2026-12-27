// KNOB-LEDGER live 2 (ELAN-V2 §2 · kit/elan-ledger) — the guardian's stage-slot up-steps go through the one knob ledger.
//
// S: 12-09 the stage-slots allocator stepped caps up (#44712 step_up_on_queue) with no record of whether a step drained the queue;
//    a step that did nothing was simply followed by the next one after the cooldown.
// C: ELAN-V2 — one knob row per change · verified after the policy cooldown (kept / reverted) · 2 no-effect in a row → frozen ⊕ parent Rx.
// A: a pure pass after the allocator's tick: every up-step (cap > prev) is one row `stage-slots.<stage>.cap` (from → to · clamp
//    [floor, ceiling] · reason = the allocator's why · verify_at = one cooldown · revert_if = finished units plus running delta is zero) ·
//    the sweep checks runnable demand and room before judging throughput · a frozen stage holds its cap (the up-step is cancelled with the reason)
//    and the freeze opens one Rx to the parent. Down-steps stay the allocator's own loss rule (not a knob guess).
// 세 얼굴: 관측 = <stateRoot>/elan/guardian/knobs.jsonl ⊕ the snapshot why / 판단 근거 = valid demand, free room and throughput at verify_at /
//   수복과 인계 = a frozen stage stops stepping up · one Rx to OP (the structure, not the slot count, is the cause).
import { activeFreeze, knobChange, sweepKnobs, type ElanLedgerPolicy, type KnobRow, type RxRow } from '../elan-ledger/index.js';
import { latestKnobs } from '../elan-ledger/knob.js';
import { STAGES, type Stage, type StageSlotsPolicy, type StageSlotsSnapshot } from './index.js';

const MIN_MS = 60_000; // not-policy: unit conversion
export const stageKnob = (stage: Stage): string => `stage-slots.${stage}.cap`;
const queueKpi = (stage: Stage): string => `${stage}.queue`;
const doneKpi = (stage: Stage): string => `${stage}.done`;

type LaneRow = { roomAll?: number; open?: ReadonlyArray<{ host: string }>; closed?: ReadonlyArray<{ host: string; why: string }> };
type Row = { blocked?: string | null; cap?: number; prev?: number; delta?: number; why?: string; queueDepth?: number; doneInWindow?: number; room?: number; localRoom?: number; wired?: boolean; lastGoodCap?: number | null; lane?: LaneRow };

// KNOB-FREEZE-HOST-LOSS: a lane host closed only because the slot count does not need it, or because its room is used up (leases ·
// load) is still in the lane — not lost. Anything else (not routable: down · unhealthy · reserved · unanswered) or gone = lost.
const STILL_THERE = /^(?:not needed for the slot count|host-slot leases full|host load )/u;
/** Pure: the hosts a freeze was measured on that have left the stage's lane since (absent · closed as not routable). */
export function lostLaneHosts(freeze: Pick<KnobRow, 'hosts'>, lane: LaneRow | undefined): string[] {
  if (!freeze.hosts?.length || !lane) return [];
  const open = new Set((lane.open ?? []).map(o => o.host));
  const closed = new Map((lane.closed ?? []).map(c => [c.host, c.why] as const));
  return freeze.hosts.filter(h => !open.has(h) && (!closed.has(h) || !STILL_THERE.test(closed.get(h)!)));
}

export interface StageKnobGate { readonly snapshot: StageSlotsSnapshot; readonly rows: KnobRow[]; readonly escalations: RxRow[]; readonly held: Stage[] }

export type VerifyStage = (stage: Stage, cap: number, hostRoom: number | null, waiting: number, since?: number) => import('../elan-ledger/knob.js').StageReading | null;
export function gateStageSlots(o: { actions?: string[]; verifyStage?: VerifyStage; snapshot: StageSlotsSnapshot; policy: StageSlotsPolicy; ledger: readonly KnobRow[]; elan: string; parent: string; now: Date; elanPolicy: ElanLedgerPolicy }): StageKnobGate {
  const rowOf = (s: Stage): Row | undefined => o.snapshot.stages[s] as Row | undefined;
  const read = (kpi: string): number | null => {
    const qs = STAGES.find(s => queueKpi(s) === kpi); const ds = STAGES.find(s => doneKpi(s) === kpi);
    const v = qs ? rowOf(qs)?.queueDepth : ds ? rowOf(ds)?.doneInWindow : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const sample = (stage: Stage, cap: number, since?: number) => {
    const st = rowOf(stage);
    const waiting = st?.queueDepth;
    if (!st || typeof waiting !== 'number' || !Number.isFinite(waiting) || st.blocked === 'no-signal') {
      const reason = !st ? 'missing stage' : !Number.isFinite(waiting) ? 'missing queueDepth' : 'no-signal';
      o.actions?.push(`knob ${stage} verification unavailable: ${reason}`);
      return null;
    }
    const hostRoom = st.lane?.roomAll ?? st.localRoom ?? (stage === 'fleet-impl' ? st.room ?? null : null);
    return o.verifyStage ? o.verifyStage(stage, cap, hostRoom, waiting, since) : { demand: waiting, hostRoom, capRoom: cap };
  };
  const ledger = o.ledger.filter(r => r.elan === o.elan && STAGES.some(s => r.knob === stageKnob(s)));
  const swept = sweepKnobs(ledger, o.now, read, o.elanPolicy, () => o.parent, row => {
    const stage = STAGES.find(s => stageKnob(s) === row.knob)!;
    const st = rowOf(stage);
    // The proposed up-step has not taken effect yet. Compare against the cap in force.
    return sample(stage, st?.prev ?? row.to, Date.parse(row.at));
  });
  // Fold closures first so a recovered reading can release the next step on this tick.
  const pending = new Set(latestKnobs([...ledger, ...swept.rows]).filter(r => r.status === 'applied').map(r => r.knob));
  const rows: KnobRow[] = [...swept.rows]; const held: Stage[] = [];
  const stages: Record<string, unknown> = { ...o.snapshot.stages };
  for (const s of STAGES) {
    const st = rowOf(s); const p = o.policy.stages[s];
    if (!st || st.wired === false || !p || typeof st.cap !== 'number' || typeof st.prev !== 'number' || st.cap <= st.prev) continue;
    if (swept.rows.some(r => r.knob === stageKnob(s) && r.status === 'reverted' && r.reading?.work)) continue;
    if (pending.has(stageKnob(s))) {
      stages[s] = { ...st, cap: st.prev, delta: 0, ...(typeof st.lastGoodCap === 'number' ? { lastGoodCap: st.prev } : {}),
        why: `${st.why ?? ''} · 이전 증설 검증 대기 — ${st.prev} 유지`.trim() };
      continue;
    }
    const last = activeFreeze([...o.ledger, ...rows], o.elan, stageKnob(s), o.now, o.elanPolicy.knob.freezeTtlMin);
    // KNOB-FREEZE-HOST-LOSS (12-14 land: 10→29 measured on minim5 ⊕ msb1 · msb1 went dark 04:31Z → «no effect ×2» froze the stage, a
    // transient room 0 took the cap 10 → 0 and the freeze then held 0 for two hours with 74 slots of lane room): a freeze whose own
    // hosts left the lane is host loss, not a structure fault — one `kept` row lifts it (the lost hosts named) and this tick's
    // up-step is recalculated on the lane without them (the normal knob row below).
    const lost = last ? lostLaneHosts(last, st.lane) : [];
    // A spot can rejoin without losing any of the original hosts. Only retry a measured
    // host-bound freeze when live dispatch now has both work and room beyond the cap.
    const before = last?.reading;
    const priorRoom = before?.hostRoom;
    const recovered = last && !lost.length && o.verifyStage && before &&
      priorRoom != null && before.capRoom != null && priorRoom <= before.capRoom
      ? sample(s, st.prev) : null;
    if (last && priorRoom != null && recovered && recovered.hostRoom != null && recovered.capRoom != null &&
        recovered.hostRoom > recovered.capRoom && recovered.hostRoom > priorRoom &&
        recovered.demand > recovered.capRoom && recovered.demand >= (o.elanPolicy.knob.stageMinValidDemand ?? 0)) {
      rows.push({ ...last, id: `${o.elan}:${stageKnob(s)}:room-recovered:${o.now.toISOString()}`, from: st.prev, to: st.prev,
        status: 'kept', at: o.now.toISOString(), reading: recovered,
        why: `Stage room recovered from ${priorRoom} to ${recovered.hostRoom} with ${recovered.demand} runnable jobs and ${recovered.capRoom} cap slots free` });
    } else if (last && lost.length) {
      rows.push({ ...last, id: `${o.elan}:${stageKnob(s)}:host-loss:${o.now.toISOString()}`, from: st.prev, to: st.prev, status: 'kept', at: o.now.toISOString(),
        why: `host loss: ${lost.join(',')} left the lane after the ${last.at} freeze — recalculated without them (not a structure fault)` });
    } else if (last) {
      // A freeze is a ceiling at the last value that worked (frozen.from), not a pin: a cap that fell below it (lane room 0 for a tick)
      // climbs back to it as room returns · above it the up-step stays cancelled.
      const ceiling = Math.max(st.prev, Math.min(st.cap, last.from));
      held.push(s);
      stages[s] = { ...st, cap: ceiling, delta: ceiling - st.prev, ...(typeof st.lastGoodCap === 'number' ? { lastGoodCap: ceiling } : {}),
        why: `${st.why ?? ''} · 손잡이 동결(효과 없는 증설 ${o.elanPolicy.knob.freezeAfterNoEffect}회 · ${last.at}) — ${ceiling > st.prev ? `마지막 효과 값 ${last.from} 까지 ${st.prev}→${ceiling}` : '그대로'} · 구조 처방 대기`.trim() };
      continue;
    }
    const baseline = sample(s, st.prev, o.now.getTime());
    const d = typeof st.doneInWindow === 'number' && Number.isFinite(st.doneInWindow) ? st.doneInWindow : null;
    if (!baseline || typeof st.queueDepth !== 'number' || !Number.isFinite(st.queueDepth) || (!baseline?.work && d === null)) {
      o.actions?.push(`knob ${s}: throughput unavailable; raise awaits measurement`);
      stages[s] = { ...st, cap: st.prev, delta: 0, lastGoodCap: st.prev };
      continue;
    }
    const revertIf = baseline?.work ? `${s}.throughput <= 0` : `${doneKpi(s)} <= ${d}`;
    const row = knobChange({ elan: o.elan, knob: stageKnob(s), from: st.prev, to: st.cap, clamp: [p.floor, Number.isFinite(p.ceiling) ? Math.max(p.ceiling, st.cap) : st.cap]   /* land: no ceiling (measured room) → the step itself */, reason: st.why ?? 'stage-slots up-step',
      verify_at: new Date(o.now.getTime() + p.cooldownMin * MIN_MS).toISOString(), revert_if: revertIf }, [...o.ledger, ...rows], o.now, o.elanPolicy.knob.freezeTtlMin);
    const hosts = (st.lane?.open ?? []).map(h => h.host);
    rows.push({ ...row, ...(hosts.length ? { hosts } : {}), ...(baseline?.work ? { reading: baseline } : {}) });
  }
  for (const r of swept.reverts.filter(r => swept.rows.some(row => row.knob === r.knob && row.status === 'reverted' && row.reading?.work))) {
    const s = STAGES.find(s => stageKnob(s) === r.knob)!;
    const st = rowOf(s)!;
    stages[s] = { ...st, cap: r.to, delta: r.to - st.prev!, lastGoodCap: r.to, why: 'Throughput did not increase; restored previous cap' };
  }
  const line = held.length ? `${o.snapshot.line} · 동결 ${held.join(',')}` : o.snapshot.line;
  return { snapshot: { ...o.snapshot, stages: stages as StageSlotsSnapshot['stages'], line }, rows, escalations: swept.escalations, held };
}

/** A single, time-limited policy decision; omitted fields keep the policy value. */
export interface StageSlotsOverride {
  actor: 'OP' | 'GUARDIAN'; stage: Stage; reason: string; at: string; expiresAt: string;
  floor?: number; stepDown?: number | null; ghMinShareLeft?: number;
}

export function validateStageSlotsOverride(value: unknown, policy: StageSlotsPolicy, now: Date): StageSlotsOverride {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid override');
  const r = value as StageSlotsOverride;
  if ((r.actor !== 'OP' && r.actor !== 'GUARDIAN') || !STAGES.includes(r.stage) || !policy.stages[r.stage] || typeof r.reason !== 'string' || !r.reason.trim()) throw new Error('invalid actor, stage or reason');
  if (typeof r.at !== 'string' || typeof r.expiresAt !== 'string') throw new Error('invalid override timestamps');
  const start = Date.parse(r.at), end = Date.parse(r.expiresAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > now.getTime() || end <= now.getTime() || end <= start) throw new Error('invalid override expiry');
  if (r.floor === undefined && r.stepDown === undefined && r.ghMinShareLeft === undefined) throw new Error('empty override');
  if (r.floor !== undefined && (!Number.isSafeInteger(r.floor) || r.floor < 0 || r.floor > policy.stages[r.stage]!.ceiling)) throw new Error('invalid floor');
  if (r.stepDown !== undefined && r.stepDown !== null && (!Number.isSafeInteger(r.stepDown) || r.stepDown < 1)) throw new Error('invalid stepDown');
  if (r.ghMinShareLeft !== undefined && (!Number.isFinite(r.ghMinShareLeft) || r.ghMinShareLeft < 0 || r.ghMinShareLeft > 1)) throw new Error('invalid gh budget');
  return r;
}

/** Latest valid decision per stage wins as a whole; expiration restores the base policy. */
export function applyStageSlotsOverrides(policy: StageSlotsPolicy, ledger: readonly unknown[], now: Date, ceilings: Partial<Record<Stage, number>> = {}): StageSlotsPolicy {
  const latest = new Map<Stage, StageSlotsOverride>();
  for (const value of ledger) {
    try {
      // Select the winner before checking expiry. A shorter replacement must never revive an older decision.
      const at = new Date((value as StageSlotsOverride).at);
      if (!Number.isFinite(at.getTime()) || at > now) continue;
      const row = value as StageSlotsOverride & { admittedCeiling?: unknown };
      const admitted = row.admittedCeiling;
      const stage = row.stage;
      // Legacy rows lack an admission ceiling. Select structurally valid rows
      // before checking today's ceiling: otherwise an old decision can revive.
      // An unverifiable out-of-policy legacy winner is not applied below.
      const hasAdmission = typeof admitted === 'number' && Number.isFinite(admitted);
      if (admitted !== undefined && !hasAdmission) continue;
      const admissionPolicy = STAGES.includes(stage) && policy.stages[stage]
        ? { ...policy, stages: { ...policy.stages, [stage]: { ...policy.stages[stage]!, ceiling: hasAdmission ? admitted : Number.MAX_SAFE_INTEGER } } }
        : policy;
      const r = validateStageSlotsOverride(value, admissionPolicy, at);
      const previous = latest.get(r.stage);
      if (!previous || Date.parse(r.at) >= Date.parse(previous.at)) latest.set(r.stage, r);
    } catch { /* malformed and future decisions have no effect */ }
  }
  const stages = { ...policy.stages };
  for (const [stage, r] of latest) {
    if (Date.parse(r.expiresAt) <= now.getTime()) continue;
    const base = stages[stage]!;
    // No admission evidence for a legacy floor above today's ceiling: suppress
    // the superseded row, but do not apply the unverifiable replacement.
    const admission = (r as StageSlotsOverride & { admittedCeiling?: unknown }).admittedCeiling;
    if (admission === undefined && r.floor !== undefined && r.floor > base.ceiling) continue;
    // A raised floor must not make the allocator discard a lower, valid phase ceiling.
    const knob = ceilings[stage];
    const ceiling = knob !== undefined && knob >= base.floor ? Math.floor(knob) : base.ceiling;
    stages[stage] = {
      ...base,
      ...(r.floor !== undefined && { floor: Math.min(r.floor, ceiling) }),
      ...(r.stepDown !== undefined && { stepDown: r.stepDown }),
      ...(r.ghMinShareLeft !== undefined && { ghMinShareLeft: r.ghMinShareLeft }),
    };
  }
  return { ...policy, stages };
}
