// COS-CALIBRATE-AUTO-ADOPT (0.4.4 P0 · CEO 12-02 14:1x «서명된 상한 안에서는 COS 가 바로 적용» · 14:2x «일급 결정이다»).
// 우산 = 내부 문서 `OP-PHASE` §7a. Pure part (no fs): route one recommended calibration (delegate · op · noop · wait · stale),
// the predicted KPI floor the adoption must hold, the verify verdict, and which OP card is still open (answered · escalate).
//
// S: COS writes a recommended row every hour and OP never answers (12-01 20:03Z → 12-02: 0 adoptions · the cards folded into
//    flood:COS after 12 open incidents). C: a knob change inside the caps GUARDIAN already signed waits on a human for nothing, and a
//    change outside them never reaches OP as a decision. Q: who applies what is already bounded, and how does the rest reach OP
//    first-class? A: inside the newest signed resource plan's caps (same phase · not RECOVERY · budget signed) COS adopts by itself
//    after the reject window (desired by COS · delegated) with one info card · verify after verify_after_min against the predicted
//    floor → auto revert + decision card · outside the caps → one decision mail (intent decision · deadline) · unanswered past the
//    deadline → CEO card (decisions raise).
import type { ActivePhase, CalibrationRow, DesiredRow, PhasePolicy, PhaseRow, PlanResult, ResourcePlanRow, SignatureRow } from './index.js';
import { isResourceKnob, signedResourcePlan } from './index.js';
import type { VerdictRow } from './calibrate.js';

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)
const r1 = (x: number): number => Math.round(x * 10) / 10;
const CURRENT_PLAN = '결정값(지금)'; // calibrate.ts plan name of the knobs in force

export type Route =
  | { readonly kind: 'delegate'; readonly why: string }
  | { readonly kind: 'op'; readonly why: string }
  | { readonly kind: 'noop'; readonly why: string }   // no diff — nothing to adopt, no card
  | { readonly kind: 'wait'; readonly why: string }   // a delegated adoption is still under verification
  | { readonly kind: 'stale'; readonly why: string }; // the phase moved since the draft — the next draft replaces it

export interface Kpi { readonly lands: number | null; readonly greens: number | null }

/** The diff as one stable string (dedupe key for OP cards of the same proposal). */
export function diffSig(rec: Pick<CalibrationRow, 'phase' | 'diff'>): string {
  const parts: string[] = [];
  for (const a of Object.keys(rec.diff ?? {}).sort()) for (const k of Object.keys(rec.diff![a]!).sort()) parts.push(`${a}.${k}=${rec.diff![a]![k]!.to}`);
  return `${rec.phase}|${parts.join(',')}`;
}

/** Mean of the verdict rows inside [from, to) · null when none carries the field. */
export function kpiIn(verdicts: readonly VerdictRow[], from: number, to: number): Kpi {
  const inWin = verdicts.filter(v => { const t = Date.parse(v.at); return t >= from && t < to; });
  const m = (xs: (number | null)[]): number | null => { const n = xs.filter((x): x is number => typeof x === 'number'); return n.length ? r1(n.reduce((s, x) => s + x, 0) / n.length) : null; };
  return { lands: m(inWin.map(v => v.lands)), greens: m(inWin.map(v => v.greens)) };
}

/** The KPI before `now`: the effect window, else the newest verdict row. */
export function baselineKpi(verdicts: readonly VerdictRow[], policy: PhasePolicy, now: number): Kpi {
  const k = kpiIn(verdicts, now - policy.calibration.effectWindowMin * MIN, now + 1);
  if (k.lands !== null) return k;
  const last = [...verdicts].reverse().find(v => Date.parse(v.at) <= now);
  return last ? { lands: last.lands, greens: last.greens } : { lands: null, greens: null };
}

/** The predicted floor: baseline × min(1, (best − k·sd) ÷ current plan) × (1 − tolerance). Null field = no floor on it. */
export function predictFloor(rec: Pick<CalibrationRow, 'plans' | 'best'>, baseline: Kpi, policy: PhasePolicy): Kpi {
  const best = rec.plans?.find(p => p.name === rec.best);
  const cur = rec.plans?.find(p => p.name === CURRENT_PLAN);
  const { floorSdK, kpiTolerancePct } = policy.delegation;
  const one = (b: number | null, pick: (p: PlanResult) => { mean: number; sd: number }): number | null => {
    if (b === null || !best) return null;
    const lo = pick(best).mean - floorSdK * pick(best).sd;
    const c = cur ? pick(cur).mean : 0;
    const ratio = c > 0 ? Math.min(1, Math.max(0, lo / c)) : 1;
    return r1(b * ratio * (1 - kpiTolerancePct / 100));
  };
  return { lands: one(baseline.lands, p => p.lands), greens: one(baseline.greens, p => p.greens) };
}

const newestPlan = (rows: readonly PhaseRow[]): ResourcePlanRow | null => { for (let i = rows.length - 1; i >= 0; i--) { const r = rows[i]!; if (r.type === 'resource-plan') return r; } return null; };
const signatureOf = (rows: readonly PhaseRow[], planId: string): SignatureRow | null => (rows.filter((r): r is SignatureRow => r.type === 'signature' && r.of === planId).at(-1) ?? null);

/** Delegated adoptions not verified yet (the newest first). */
export function unverifiedDelegations(rows: readonly PhaseRow[]): DesiredRow[] {
  const verified = new Set(rows.flatMap(r => r.type === 'verify' && r.verdict !== 'deferred' ? [r.of] : []));
  return rows.filter((r): r is DesiredRow => r.type === 'desired' && r.delegated === true && !verified.has(r.id)).reverse();
}

/** Route one recommended calibration. Order: stale → noop → RECOVERY → in-flight verification → signed plan → caps → revert cooldown → baseline. */
export function routeCalibration(rec: CalibrationRow, rows: readonly PhaseRow[], policy: PhasePolicy, active: Pick<ActivePhase, 'phase' | 'desiredId'>, baseline: Kpi, now: number): Route {
  if (rec.phase !== active.phase) return { kind: 'stale', why: `기안 국면 ${rec.phase} ≠ 지금 ${active.phase}` };
  const diffs = Object.entries(rec.diff ?? {}).flatMap(([a, kv]) => Object.entries(kv).map(([k, v]) => ({ a, k, to: v.to, from: v.from })));
  if (!rec.best || !diffs.length) return { kind: 'noop', why: '바꿀 손잡이 없음(지금 값 유지)' };
  if (active.phase === 'RECOVERY') return { kind: 'op', why: '수습 국면 — 보정 자동 적용 안 함' };
  if (!policy.delegation.enabled) return { kind: 'op', why: '위임 꺼짐(op-phase.yaml delegation.enabled)' };
  if (unverifiedDelegations(rows).length) return { kind: 'wait', why: '직전 자동 적용 검증 중' };
  const newest = newestPlan(rows);
  if (newest && signatureOf(rows, newest.id)?.decision === 'refused') return { kind: 'op', why: `예산 초과 — 최신 자원 계획 ${newest.id} 서명 거부(${newest.refusals.join(' · ').slice(0, 120)})` };
  const signed = signedResourcePlan(rows);
  if (!signed) return { kind: 'op', why: '서명된 자원 계획 없음 — 상한 모름' };
  const age = Math.round((now - Date.parse(signed.at)) / MIN);
  if (age > policy.resource.staleAfterMin) return { kind: 'op', why: `서명 계획 ${signed.id} ${age}분 전 > ${policy.resource.staleAfterMin}분 — 상한 낡음` };
  const outside: string[] = [];
  for (const d of diffs) {
    const min = policy.simKnobs.find(k => k.owner === d.a && k.knob === d.k)?.min;
    const cap = isResourceKnob(policy, d.a, d.k) ? signed.plans[rec.phase]?.[d.a]?.[d.k] : signed.simCaps?.[rec.phase]?.[d.a]?.[d.k];
    if (typeof cap !== 'number') outside.push(`${d.a}.${d.k} 상한 없음(서명 계획)`);
    else if (min !== undefined && d.to < min) outside.push(`${d.a}.${d.k} ${d.to} < 하한 ${min}`);
    else if (d.to > cap) outside.push(`${d.a}.${d.k} ${d.to} > 상한 ${cap}`);
  }
  if (outside.length) return { kind: 'op', why: `서명 상한 밖 — ${outside.join(' · ')}` };
  const sig = diffSig(rec);
  const coolMs = policy.delegation.revertedCooldownH * 60 * MIN;
  const reverted = rows.find(r => r.type === 'verify' && r.verdict === 'reverted' && r.sig === sig && now - Date.parse(r.at) < coolMs);
  if (reverted) return { kind: 'op', why: `같은 보정이 ${Math.round((now - Date.parse(reverted.at)) / 60 / MIN)}시간 전 되돌려짐` };
  if (baseline.lands === null) return { kind: 'op', why: '실측 없음 — 되돌림 기준(예측 하한)을 못 세움' };
  return { kind: 'delegate', why: `서명 계획 ${signed.id} 상한 안 · 국면 ${rec.phase} 그대로` };
}

/** Did the KPI after the adoption fall below the floor? null = not enough measurement yet. */
export function verifyVerdict(after: Kpi, floor: Kpi): { worse: boolean; why: string } | null {
  if (after.lands === null && after.greens === null) return null;
  const bad: string[] = [];
  if (floor.lands !== null && after.lands !== null && after.lands < floor.lands) bad.push(`착지/h ${after.lands} < 하한 ${floor.lands}`);
  if (floor.greens !== null && after.greens !== null && after.greens < floor.greens) bad.push(`초록/h ${after.greens} < 하한 ${floor.greens}`);
  return bad.length ? { worse: true, why: bad.join(' · ') } : { worse: false, why: `착지/h ${after.lands ?? '?'} ≥ ${floor.lands ?? '?'} · 초록/h ${after.greens ?? '?'} ≥ ${floor.greens ?? '?'}` };
}

/** An OP card is answered when OP (or anyone) decided its calibration, or OP wrote a desired row after it. */
export function cardAnswered(card: OpCardRow, rows: readonly PhaseRow[], decider: string): boolean {
  return rows.some(r => r.at >= card.at && ((r.type === 'calibration' && r.decision !== 'recommended' && r.of === card.of) || (r.type === 'desired' && r.by === decider)));
}

/** COS → OP card (the first-class decision mail · or an info card for an adoption) · one per key. */
export interface OpCardRow { readonly v: 1; readonly id: string; readonly type: 'op-card'; readonly at: string; readonly by: string; readonly why: string; readonly kind: 'decision' | 'info'; readonly of: string; readonly key: string; readonly sig: string | null; readonly mailId: number | null; readonly deadlineAt: string | null }
/** An OP decision card unanswered past its deadline → one CEO card. */
export interface EscalationRow { readonly v: 1; readonly id: string; readonly type: 'escalation'; readonly at: string; readonly by: string; readonly why: string; readonly of: string; readonly to: string; readonly receipt: string }
/** Deferred rows keep verification pending and record the next measurement window. */
interface VerifyResult { readonly v: 1; readonly id: string; readonly type: 'verify'; readonly at: string; readonly by: string; readonly why: string; readonly of: string; readonly calibration: string; readonly sig: string; readonly after: Kpi; readonly floor: Kpi }
export type VerifyRow = VerifyResult & (
  | { readonly verdict: 'ok' | 'reverted' | 'unknown' }
  | { readonly verdict: 'deferred'; readonly window: { readonly from: string; readonly to: string }; readonly remeasure: { readonly from: string; readonly verifyAt: string }; readonly confounders: readonly string[] }
);
