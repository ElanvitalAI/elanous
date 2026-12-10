// KNOB-LEDGER live 2 (ELAN-V2 §2 · kit/elan-ledger) — the guardian's stage-slot up-steps go through the one knob ledger.
//
// S: 12-09 the stage-slots allocator stepped caps up (#44712 step_up_on_queue) with no record of whether a step drained the queue;
//    a step that did nothing was simply followed by the next one after the cooldown.
// C: ELAN-V2 — one knob row per change · verified at verify_at (kept / reverted) · 2 no-effect in a row → frozen ⊕ parent Rx.
// A: a pure pass after the allocator's tick: every up-step (cap > prev) is one row `stage-slots.<stage>.cap` (from → to · clamp
//    [floor, ceiling] · reason = the allocator's why · verify_at = one cooldown · revert_if = the stage queue did not shrink) ·
//    the sweep closes rows on the same snapshot's queue · a frozen stage holds its cap (the up-step is cancelled with the reason)
//    and the freeze opens one Rx to the parent. Down-steps stay the allocator's own loss rule (not a knob guess).
// 세 얼굴: 관측 = <stateRoot>/elan/guardian/knobs.jsonl ⊕ the snapshot why / 판단 근거 = queueDepth before vs at verify_at /
//   수복과 인계 = a frozen stage stops stepping up · one Rx to OP (the structure, not the slot count, is the cause).
import { knobChange, sweepKnobs, type ElanLedgerPolicy, type KnobRow, type RxRow } from '../elan-ledger/index.js';
import { STAGES, type Stage, type StageSlotsPolicy, type StageSlotsSnapshot } from './index.js';

const MIN_MS = 60_000; // not-policy: unit conversion
export const stageKnob = (stage: Stage): string => `stage-slots.${stage}.cap`;
const queueKpi = (stage: Stage): string => `${stage}.queue`;

type Row = { cap?: number; prev?: number; delta?: number; why?: string; queueDepth?: number; wired?: boolean; lastGoodCap?: number | null };

export interface StageKnobGate { readonly snapshot: StageSlotsSnapshot; readonly rows: KnobRow[]; readonly escalations: RxRow[]; readonly held: Stage[] }

export function gateStageSlots(o: { snapshot: StageSlotsSnapshot; policy: StageSlotsPolicy; ledger: readonly KnobRow[]; elan: string; parent: string; now: Date; elanPolicy: ElanLedgerPolicy }): StageKnobGate {
  const rowOf = (s: Stage): Row | undefined => o.snapshot.stages[s] as Row | undefined;
  const read = (kpi: string): number | null => {
    const st = STAGES.find(s => queueKpi(s) === kpi);
    const q = st ? rowOf(st)?.queueDepth : undefined;
    return typeof q === 'number' && Number.isFinite(q) ? q : null;
  };
  const swept = sweepKnobs(o.ledger, o.now, read, o.elanPolicy, () => o.parent);
  const latest = new Map<string, KnobRow>();
  for (const r of [...o.ledger, ...swept.rows]) if (r.elan === o.elan) latest.set(r.knob, r);
  const rows: KnobRow[] = [...swept.rows]; const held: Stage[] = [];
  const stages: Record<string, unknown> = { ...o.snapshot.stages };
  for (const s of STAGES) {
    const st = rowOf(s); const p = o.policy.stages[s];
    if (!st || st.wired === false || !p || typeof st.cap !== 'number' || typeof st.prev !== 'number' || st.cap <= st.prev) continue;
    const last = latest.get(stageKnob(s));
    if (last?.status === 'frozen') {
      held.push(s);
      stages[s] = { ...st, cap: st.prev, delta: 0, ...(typeof st.lastGoodCap === 'number' ? { lastGoodCap: st.prev } : {}), why: `${st.why ?? ''} · 손잡이 동결(효과 없는 증설 ${o.elanPolicy.knob.freezeAfterNoEffect}회 · ${last.at}) — 그대로 · 구조 처방 대기`.trim() };
      continue;
    }
    const q = typeof st.queueDepth === 'number' ? st.queueDepth : null;
    if (q === null) continue;   // no queue read → nothing to verify against (never a guessed baseline)
    const row = knobChange({ elan: o.elan, knob: stageKnob(s), from: st.prev, to: st.cap, clamp: [p.floor, Number.isFinite(p.ceiling) ? Math.max(p.ceiling, st.cap) : st.cap]   /* land: no ceiling (measured room) → the step itself */, reason: st.why ?? 'stage-slots up-step',
      verify_at: new Date(o.now.getTime() + p.cooldownMin * MIN_MS).toISOString(), revert_if: `${queueKpi(s)} >= ${q}` }, [...o.ledger, ...rows], o.now);
    rows.push(row); latest.set(row.knob, row);
  }
  const line = held.length ? `${o.snapshot.line} · 동결 ${held.join(',')}` : o.snapshot.line;
  return { snapshot: { ...o.snapshot, stages: stages as StageSlotsSnapshot['stages'], line }, rows, escalations: swept.escalations, held };
}
