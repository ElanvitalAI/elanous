// KNOB-LEDGER live 1 (ELAN-V2 §2 · kit/elan-ledger) — the train manager's knob changes go through the one knob ledger.
//
// S: 12-09 `train.max_cars` moved 8 → 4 four times in 60 min with no effect. adaptPolicy recomputes the knobs from the base policy
//    every run, so one halving was logged as a new «change» each tick, nothing verified it, and nothing froze it — only the
//    refusal supervisor's own count (refusals.ts no_effect_after) eventually dropped the situation for one window.
// C: ELAN-V2 — one knob row per change (from → to · clamp · reason · verify_at · revert_if) · kept / reverted at verify_at ·
//    2 no-effect in a row → frozen ⊕ escalated to the parent.
// A: a pure gate between adaptPolicy and the run: the same change already applied = no new row · verify_at passed → kept (the
//    situation's signal dropped) or reverted (it did not, or it is unmeasured) · a frozen knob's situations are dropped this run
//    and the freeze opens one Rx to the parent (liaison-map up). Numbers: the verify window = train-situations.yaml
//    refusals.window_min (the same «창» the refusal supervisor reads); the freeze count = elan-ledger.yaml.
// 세 얼굴: 관측 = <stateRoot>/elan/train-manager/knobs.jsonl ⊕ the run ledger `train.knob` lines / 판단 근거 = the row's revert_if on
//   the situation's own signal rate / 수복과 인계 = frozen → the situation stops moving the knob · one Rx to OP (parent).
import { knobChange, sweepKnobs, type ElanLedgerPolicy, type KnobRow, type RxRow } from '../../kit/elan-ledger/index.js';
import type { Adjustment, LedgerSignals, SituationSignal, TrainSituations } from './adapt.js';

const MIN_MS = 60_000; // not-policy: unit conversion

/** The signal rate a situation reads (null = no checks in the window → unmeasured). */
export function signalRate(signals: LedgerSignals, signal: SituationSignal): number | null {
  if (!signals.checks || signal === 'host_pass_rate') return null;
  const count = signal === 'main_red_rate' ? signals.mainRed : signal === 'flaky_rate' ? signals.flaky : signals.unmeasured;
  return Math.round((count / signals.checks) * 1000) / 1000;
}

export interface KnobGateResult {
  /** rows to append to the knob ledger (closures ⊕ freezes ⊕ new changes) */
  readonly rows: KnobRow[];
  /** one Rx per newly frozen knob (to the parent) */
  readonly escalations: RxRow[];
  /** situations whose knob is frozen — adaptPolicy runs again without them */
  readonly dropped: string[];
}

export function gateKnobs(o: {
  adjustments: readonly Adjustment[]; signals: LedgerSignals; situations: TrainSituations;
  ledger: readonly KnobRow[]; elan: string; parent: string; now: Date; policy: ElanLedgerPolicy;
}): KnobGateResult {
  const verifyMin = o.situations.refusals?.windowMin ?? null;
  if (verifyMin === null) return { rows: [], escalations: [], dropped: [] };   // no window declared → the gate is off (never a guess)
  const read = (kpi: string): number | null => signalRate(o.signals, kpi as SituationSignal);
  const swept = sweepKnobs(o.ledger, o.now, read, o.policy, () => o.parent);
  const latest = new Map<string, KnobRow>();
  // the newest row per knob of this elan (a frozen knob takes no new row after its freeze, so its newest row stays «frozen»)
  for (const r of [...o.ledger, ...swept.rows]) if (r.elan === o.elan) latest.set(r.knob, r);
  const rows: KnobRow[] = [...swept.rows]; const dropped: string[] = [];
  for (const a of o.adjustments) {
    if (typeof a.from !== 'number' || typeof a.to !== 'number') continue;   // check.avoid_host is a placement, not a number
    const s = o.situations.situations.find(x => x.id === a.situation);
    if (!s) continue;
    const last = latest.get(a.knob);
    if (last?.status === 'frozen') { if (!dropped.includes(s.id)) dropped.push(s.id); continue; }
    if (last?.status === 'applied') continue;   // the same change is still waiting for its verify_at — not a new change
    const rate = signalRate(o.signals, s.signal);
    if (rate === null) continue;
    const adj = s.adjust.find(x => x.knob === a.knob);
    // the clamp is the situation's own YAML bounds around the base value it moves from (adaptPolicy starts from the base policy)
    const lo = Math.min(adj?.min ?? a.to, a.to, a.from); const hi = Math.max(adj?.max ?? a.from, a.to, a.from);
    const row = knobChange({ elan: o.elan, knob: a.knob, from: a.from, to: a.to, clamp: [lo, hi], reason: `${s.id}: ${s.reason}`,
      verify_at: new Date(o.now.getTime() + verifyMin * MIN_MS).toISOString(),
      // ELAN-V2: «기대 방향과 반대이면 되돌린다» — the situation's signal did not drop below what it was at the change
      revert_if: `${s.signal} >= ${rate}` }, [...o.ledger, ...rows], o.now);
    rows.push(row); latest.set(a.knob, row);
  }
  return { rows, escalations: swept.escalations, dropped };
}
