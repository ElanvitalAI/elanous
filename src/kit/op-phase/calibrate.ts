// OP-PHASE-LEDGER — the COS calibration (대표 12-01 21:1x «OP 가 전체 계획을 보고 다시 칼리브레이션» · «dry-run 시뮬레이션을 해 보고
// 다시 조정» · 21:2x «calibrator = COS» · «드라이런은 시뮬월드에서» · 21:3x «초기값을 던지고 · 용량은 상시 공개 · COS 가 직접 조정해
// 시뮬 → OP 결정 → 하달» · «감독자 제안 + COS 관찰 → 재보정»).
//
// One pure function over measured facts: (1) facts table with sources · (2) effect of the last phase change (did the knob move the
// number) · (3) the binding stage from the hourly verdict · (4) the world fitted to the hour (policy fit grid · closest sim to the
// measured lands/h with that stage busiest) · (5) plans = decided knobs ⊕ supervisor proposals ⊕ one step on each sim knob ⊕ two on
// the binding knob · (6) sim-world dry-run (src/ux-sim/sim-world/fed-org/model.ts simulate — the existing seeded pipeline world, no new
// engine) over seeds 1–5 (mean ± sd), a one-seed pre-filter when plans exceed prefilter_max · (7) best plan, diff, realistic target.
import { simulate, type Structure, type StructureId } from '../../ux-sim/sim-world/fed-org/model.js';
import { isResourceKnob, knobValue, rowId, signedResourcePlan, type ActivePhase, type CalibrationRow, type PhasePolicy, type PhaseRow, type PhaseSubscription, type PhaseTargets, type PlanResult, type ProposalRow, type SimKnob } from './index.js';
import { diffSig } from './delegate.js';

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)

/** One hourly verdict row of the throughput controller ({stateRoot}/loops/throughput-controller.jsonl · rows with `verdict`). */
export interface VerdictRow { readonly at: string; readonly verdict: string; readonly landedByLane?: import('../../fed-state/main-landings.js').LandingLanes; readonly lands: number | null; readonly greens: number | null;
  /** where the numbers were read (absent = the controller's own row) */ readonly source?: string }
export type Knobs = Record<string, Record<string, number>>;

export interface CalibrateInput {
  readonly policy: PhasePolicy;
  readonly active: ActivePhase;
  readonly rows: readonly PhaseRow[];
  readonly subs: readonly PhaseSubscription[];
  /** Base policy values of every sim-knob owner and subscriber (actor → policies:) — the agent.yaml numbers. */
  readonly bases: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly verdicts: readonly VerdictRow[];
  readonly now: Date;
  readonly sources: { readonly verdicts: string; readonly ledger: string };
  /** Test seam: the world runner (default = sim-world fed-org simulate). */
  readonly sim?: (patch: Partial<Structure>, seed: number) => { lands: number; greens: number; util: Record<string, number>; readyEmpty: number };
}

const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: readonly number[]): number => { const m = mean(xs); return xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)) : 0; };
const r1 = (x: number): number => Math.round(x * 10) / 10;

export function defaultSim(structure: string, hours: number): NonNullable<CalibrateInput['sim']> {
  return (patch, seed) => {
    const r = simulate({ structure: structure as StructureId, seed, hours, patch });
    return { lands: r.landsPerH, greens: r.greensPerH, util: { ...r.util }, readyEmpty: r.readyEmptyShare };
  };
}

const SHARE_FIELDS = new Set(['judgeAutoShare', 'evidenceShare', 'greenCloser', 'visibleReady']);

const isExcludedKnob = (policy: PhasePolicy, owner: string, knob: string): boolean =>
  (policy.excludedSimKnobs ?? []).some(e => e.owner === owner && e.knob === knob);

const activeSimKnobs = (policy: PhasePolicy): readonly SimKnob[] =>
  policy.simKnobs.filter(k => !isExcludedKnob(policy, k.owner, k.knob));

/** The sim field value of a knob (field = knob × scale · invert ÷ knob · else knob · integer fields rounded, ≥ 1 · share fields ≤ 1). */
export function fieldOf(k: SimKnob, v: number): number {
  const x = (k.offset ?? 0) + (k.scale !== undefined ? v * k.scale : k.invert !== undefined ? k.invert / Math.max(v, 1e-6) : v);
  if (['judgeServers', 'laneWidth', 'burstAtQueue'].includes(k.field)) return Math.max(1, Math.round(x));
  if (SHARE_FIELDS.has(k.field)) return Math.max(0, Math.min(1, x));
  return Math.max(0.1, x);
}

/** The knobs in force for every active sim-knob owner (decided › phase table › base · excluded knobs omitted). */
export function decidedKnobs(policy: PhasePolicy, active: Pick<ActivePhase, 'phase' | 'knobs'>, subs: readonly PhaseSubscription[], bases: CalibrateInput['bases']): Knobs {
  const out: Knobs = {};
  for (const k of activeSimKnobs(policy)) {
    const base = bases[k.owner]?.[k.knob];
    if (typeof base !== 'number') continue;
    const sub = subs.find(s => s.actor === k.owner);
    const v = sub ? knobValue(sub, active, k.knob, base) : active.knobs[k.owner]?.[k.knob] ?? base;
    (out[k.owner] ??= {})[k.knob] = v;
  }
  return out;
}

const patchOf = (policy: PhasePolicy, knobs: Knobs): Partial<Structure> => {
  const p: Record<string, number> = {};
  for (const k of activeSimKnobs(policy)) { const v = knobs[k.owner]?.[k.knob]; if (typeof v === 'number') p[k.field] = fieldOf(k, v); }
  return p as Partial<Structure>;
};
const stageOfUtil = (u: Record<string, number>, readyEmpty: number): string => {
  const e = Object.entries(u).filter(([k]) => k !== 'agents').sort((a, b) => b[1] - a[1]);
  return readyEmpty > 0.3 ? 'supply' : e[0]?.[0] ?? '?';
};

export interface CalibrateOut { readonly row: CalibrationRow; readonly table: string }

/** Newest subscriber capacity is stronger than a throughput verdict when it reports sustained failure or extreme queue age. */
export function capacityBottleneck(rows: readonly PhaseRow[], subs: readonly PhaseSubscription[], policy: PhasePolicy, bases: CalibrateInput['bases'] = {}): CalibrationRow['bottleneck'] | null {
  const { capacityFailRatio, queueAgeXTarget } = policy.calibration;
  if (capacityFailRatio === undefined && queueAgeXTarget === undefined) return null;
  const candidates: { bottleneck: NonNullable<CalibrationRow['bottleneck']>; severity: number }[] = [];
  for (const sub of subs) {
    const c = [...rows].reverse().find(r => r.type === 'capacity' && r.actor === sub.actor);
    if (!c || c.type !== 'capacity') continue;
    const mapping = Object.values(policy.bottleneckOwner).find(b => b.owner === sub.actor && b.stage !== 'none');
    if (!mapping) continue;
    const { failed, executed, queue_age_min: age } = c.fields;
    const target = bases[sub.actor]?.scale_queue_age_target_min ?? bases[sub.actor]?.queue_age_target_min;
    if (capacityFailRatio !== undefined && typeof failed === 'number' && typeof executed === 'number' && executed > 0 && failed / executed >= capacityFailRatio)
      candidates.push({ bottleneck: { ...mapping, from: `capacity ${sub.actor} failed ${failed}/${executed}` }, severity: failed / executed / Math.max(capacityFailRatio, 1e-6) });
    else if (queueAgeXTarget !== undefined && typeof age === 'number' && typeof target === 'number' && target > 0 && age > target * queueAgeXTarget)
      candidates.push({ bottleneck: { ...mapping, from: `capacity ${sub.actor} queue_age ${age}m/${target}m` }, severity: age / target / queueAgeXTarget });
  }
  return candidates.sort((a, b) => b.severity - a.severity)[0]?.bottleneck ?? null;
}

/** A rejected identical diff stays in the ledger, but cannot create another decision until its measured lands/h changes enough. */
export function suppressedByRecentReject(rows: readonly PhaseRow[], sig: string, measured: { current: number | null; at: (time: string) => number | null }, now: Date, policy: PhasePolicy): boolean {
  const quietH = policy.calibration.rejectedResendQuietH;
  if (quietH === undefined || quietH <= 0) return false;
  const rejected = [...rows].reverse().find(r => r.type === 'calibration' && r.decision === 'refused' && r.of &&
    now.getTime() - Date.parse(r.at) >= 0 && now.getTime() - Date.parse(r.at) < quietH * 60 * MIN &&
    rows.some(p => p.type === 'calibration' && p.id === r.of && diffSig(p) === sig));
  if (!rejected) return false;
  const before = measured.at(rejected.at);
  return before !== null && before > 0 && (measured.current === null || Math.abs((measured.current / before - 1) * 100) < policy.calibration.effectMinPct);
}

/** The calibration: facts → effect → bottleneck → fit → plans → sim-world → best. Pure but for the injected world. */
export function calibrate(i: CalibrateInput): CalibrateOut {
  const { policy, active } = i;
  const dr = policy.calibration.dryrun;
  const sim = i.sim ?? defaultSim(dr.structure, dr.hours);
  const at = i.now.toISOString();
  const recent = i.verdicts.slice(-policy.calibration.measuredRows);
  const lands = recent.map(v => v.lands).filter((x): x is number => typeof x === 'number');
  const greens = recent.map(v => v.greens).filter((x): x is number => typeof x === 'number');
  const measuredLands = lands.length ? r1(mean(lands)) : null;
  const measuredGreens = greens.length ? r1(mean(greens)) : null;
  const facts: { name: string; value: string; source: string }[] = [
    { name: '국면', value: `${active.phase}${active.desiredId ? ` (${active.desiredId})` : ''}`, source: i.sources.ledger },
    { name: '목표 착지/h · 초록/h', value: `${active.targets.landsPerHour} · ${active.targets.greensPerHour}`, source: active.desiredId ? i.sources.ledger : 'graphs/policies/throughput-targets.yaml' },
    { name: '실측 착지/h · 초록/h', value: `${measuredLands ?? '?'} · ${measuredGreens ?? '?'} (최근 ${recent.length}행 평균)`, source: i.sources.verdicts },
  ];
  const lanes = recent.at(-1)?.landedByLane;
  if (lanes) facts.push({ name: 'Latest hour by lane', value: Object.entries(lanes).map(([lane, n]) => lane + ' ' + n).join(' · '), source: i.sources.verdicts });
  // capacity (상시 공개) — the newest row per actor
  for (const s of i.subs) {
    const c = [...i.rows].reverse().find(r => r.type === 'capacity' && r.actor === s.actor);
    if (c && c.type === 'capacity') facts.push({ name: `용량 ${s.actor}`, value: Object.entries(c.fields).map(([k, v]) => `${k}=${v ?? '?'}`).join(' '), source: `${i.sources.ledger} capacity ${c.at.slice(11, 16)}Z` });
  }

  // (2) effect of the last phase change: lands before vs after
  const desired = i.rows.filter(r => r.type === 'desired');
  const change = desired.at(-1) ?? null;
  let effect: CalibrationRow['effect'] = null;
  if (change) {
    const t = Date.parse(change.at); const w = policy.calibration.effectWindowMin * MIN;
    const inWin = (a: number, b: number) => i.verdicts.filter(v => { const x = Date.parse(v.at); return x >= a && x < b && typeof v.lands === 'number'; }).map(v => v.lands!);
    const before = inWin(t - w, t); const after = inWin(t, t + w + 1);
    const b = before.length ? mean(before) : null; const a = after.length ? mean(after) : null;
    const delta = b !== null && a !== null && b > 0 ? Math.round((a / b - 1) * 100) : null;
    effect = { knob: `국면 ${change.phase}${change.knobs ? ' ⊕ 결정 손잡이' : ''}`, beforeLandsPerH: b === null ? null : r1(b), afterLandsPerH: a === null ? null : r1(a), deltaPct: delta,
      verdict: delta === null ? 'unknown' : delta >= policy.calibration.effectMinPct ? 'effective' : 'no-effect' };
    facts.push({ name: '직전 국면 효과', value: delta === null ? '모름(전후 실측 없음)' : `착지/h ${r1(b!)} → ${r1(a!)} (${delta >= 0 ? '+' : ''}${delta}%) · ${effect.verdict === 'effective' ? '효과 있음' : '효과 없음'}`, source: `${i.sources.verdicts} ±${policy.calibration.effectWindowMin}분` });
  }

  // (3) binding stage (the newest verdict)
  const v = recent.at(-1)?.verdict ?? null;
  const own = v ? policy.bottleneckOwner[v] : undefined;
  const bottleneck = capacityBottleneck(i.rows, i.subs, policy, i.bases) ?? (own ? { stage: own.stage, owner: own.owner, from: `verdict ${v}` } : { stage: '?', owner: 'OP', from: v ? `verdict ${v}(표에 없음)` : '실측 없음' });
  facts.push({ name: '병목', value: `${bottleneck.stage} → ${bottleneck.owner}${effect?.verdict === 'no-effect' ? ' · 직전 손잡이가 이 단계를 안 건드림' : ''}`, source: `${i.sources.verdicts} (${bottleneck.from})` });

  // (4) fit the world to the hour: the grid value of the binding stage closest to the measured lands
  const current = decidedKnobs(policy, active, i.subs, i.bases);
  let fitted: Partial<Structure> = {};
  const fit = policy.calibration.dryrun.fit[bottleneck.stage];
  if (fit && measuredLands !== null) {
    let bestErr = Infinity; let pickV: number | null = null; const tried: string[] = [];
    for (const g of fit.grid) {
      const runs = dr.seeds.map(seed => sim({ ...patchOf(policy, current), [fit.field]: g } as Partial<Structure>, seed));
      const l = mean(runs.map(r => r.lands));
      const busiest = stageOfUtil(Object.fromEntries(Object.keys(runs[0]!.util).map(k => [k, mean(runs.map(r => r.util[k]!))])), mean(runs.map(r => r.readyEmpty)));
      const err = Math.abs(l - measuredLands) + (busiest === bottleneck.stage ? 0 : measuredLands);
      tried.push(`${g}→${r1(l)}${busiest === bottleneck.stage ? '*' : ''}`);
      if (err < bestErr) { bestErr = err; pickV = g; }
    }
    if (pickV !== null) fitted = { [fit.field]: pickV } as Partial<Structure>;
    facts.push({ name: `세계 맞춤 ${fit.field}`, value: `${pickV} (격자 ${tried.join(' ')} · *=병목 일치)`, source: `실측 착지/h ${measuredLands} ⊕ 병목 ${bottleneck.stage} · graphs/policies/op-phase.yaml calibration.dryrun.fit` });
  }

  // 대표 21:5x C안: resource knobs only up to the newest SIGNED resource plan's caps (no unsigned resource number)
  const signed = signedResourcePlan(i.rows);
  const signedAge = signed ? Math.round((i.now.getTime() - Date.parse(signed.at)) / MIN) : null;
  facts.push({ name: '자원 계획(서명)', value: signed ? `${signed.id} · ${signedAge}분 전${signedAge! > policy.resource.staleAfterMin ? ' ⚠ 오래됨(직전 서명값 사용)' : ''} · 상한 ${JSON.stringify(signed.plans[active.phase] ?? {})}` : '⚠ 서명된 자원 계획 없음 — 자원 손잡이는 지금 값 고정',
    source: `${i.sources.ledger} resource-plan ⊕ signature(${policy.resource.signer})` });
  const capOf = (s: SimKnob): number => {
    if (!isResourceKnob(policy, s.owner, s.knob)) return s.max;
    const c = signed?.plans[active.phase]?.[s.owner]?.[s.knob];
    return typeof c === 'number' ? Math.min(s.max, c) : -Infinity;
  };
  // (5) plans
  const eligibleKnobs = activeSimKnobs(policy);
  const lastCal = [...i.rows].reverse().find(r => r.type === 'calibration' && r.decision === 'recommended');
  const proposals = i.rows.filter((r): r is ProposalRow => r.type === 'proposal' && (!lastCal || r.at > lastCal.at));
  const clone = (k: Knobs): Knobs => JSON.parse(JSON.stringify(k)) as Knobs;
  const plans: { name: string; knobs: Knobs }[] = [{ name: '결정값(지금)', knobs: current }];
  if (proposals.length) {
    const k = clone(current);
    let applied = 0;
    for (const p of proposals) for (const [kn, val] of Object.entries(p.knobs)) {
      if (isExcludedKnob(policy, p.actor, kn)) continue;
      const sk = eligibleKnobs.find(x => x.owner === p.actor && x.knob === kn);
      (k[p.actor] ??= {})[kn] = sk && isResourceKnob(policy, p.actor, kn) ? Math.min(val, Math.max(capOf(sk), current[p.actor]?.[kn] ?? val)) : val;
      if (sk?.min !== undefined) k[p.actor]![kn] = Math.max(sk.min, Math.min(sk.max, k[p.actor]![kn]!));
      applied++;
    }
    if (applied > 0) plans.push({ name: `감독자 제안 ${proposals.length}건`, knobs: k });
  }
  const step = (k: Knobs, s: SimKnob, n: number): Knobs | null => {
    const cur = k[s.owner]?.[s.knob]; if (typeof cur !== 'number') return null;
    const cap = capOf(s);
    if (cap < (s.min ?? -Infinity)) return null;
    const next = Math.max(s.min ?? -Infinity, Math.min(cap, Math.round((cur + s.step * n) * 1000) / 1000));
    if (s.step * (next - cur) <= 0) return null;
    const out = clone(k); out[s.owner]![s.knob] = next; return out;
  };
  for (const s of eligibleKnobs.filter(x => x.stage === bottleneck.stage)) for (const n of [1, 2]) { const k = step(current, s, n); if (k) plans.push({ name: `병목 ${s.owner}.${s.knob} +${n}단`, knobs: k }); }
  for (const s of eligibleKnobs.filter(x => x.stage !== bottleneck.stage)) { const k = step(current, s, 1); if (k) plans.push({ name: `${s.owner}.${s.knob} +1단`, knobs: k }); }
  const cut = plans.slice(0, dr.variantsMax);

  // (6) sim-world dry-run: pre-filter on one seed when many, then all seeds
  // Preserve fitted baseline for current knobs, and apply candidate deltas on top of fitted fields so judge-priority knobs move the fitted world.
  const basePatch = patchOf(policy, current);
  const applyPlan = (knobs: Knobs): Partial<Structure> => {
    const planPatch = patchOf(policy, knobs);
    const out: Record<string, unknown> = { ...planPatch, ...fitted };
    for (const [f, v] of Object.entries(planPatch)) {
      const fitVal = (fitted as Record<string, unknown>)[f];
      const baseVal = (basePatch as Record<string, unknown>)[f];
      if (typeof v === 'number' && typeof fitVal === 'number' && typeof baseVal === 'number' && v !== baseVal) {
        const next = fitVal + (v - baseVal);
        out[f] = SHARE_FIELDS.has(f) ? Math.max(0, Math.min(1, next)) : Math.max(0.1, next);
      }
    }
    return out as Partial<Structure>;
  };
  const target: PhaseTargets = active.targets;
  const score = (l: number, g: number): number => Math.min(l / Math.max(target.landsPerHour, 1e-6), 1) + Math.min(g / Math.max(target.greensPerHour, 1e-6), 1) + (l + g) / 1e4;
  let finalists = cut;
  const results: PlanResult[] = [];
  if (cut.length > dr.prefilterMax) {
    const quick = cut.map(p => { const r = sim(applyPlan(p.knobs), dr.seeds[0]!); return { p, s: score(r.lands, r.greens), r }; });
    const keep = new Set(quick.sort((a, b) => b.s - a.s).slice(0, dr.prefilterMax).map(q => q.p.name));
    keep.add(cut[0]!.name);
    finalists = cut.filter(p => keep.has(p.name));
    for (const q of quick) if (!keep.has(q.p.name)) results.push({ name: q.p.name, knobs: q.p.knobs, lands: { mean: r1(q.r.lands), sd: 0 }, greens: { mean: r1(q.r.greens), sd: 0 }, bottleneck: stageOfUtil(q.r.util, q.r.readyEmpty), seeds: [dr.seeds[0]!], engine: dr.engine, costUsdDay: null, prefilterOnly: true });
  }
  for (const p of finalists) {
    const runs = dr.seeds.map(seed => sim(applyPlan(p.knobs), seed));
    const util = Object.fromEntries(Object.keys(runs[0]!.util).map(k => [k, mean(runs.map(r => r.util[k]!))]));
    results.push({ name: p.name, knobs: p.knobs, lands: { mean: r1(mean(runs.map(r => r.lands))), sd: r1(sd(runs.map(r => r.lands))) }, greens: { mean: r1(mean(runs.map(r => r.greens))), sd: r1(sd(runs.map(r => r.greens))) },
      bottleneck: stageOfUtil(util, mean(runs.map(r => r.readyEmpty))), seeds: dr.seeds, engine: dr.engine, costUsdDay: null });
  }
  const full = results.filter(r => !r.prefilterOnly);
  const nChanges = (k: Readonly<Knobs>): number => Object.entries(k).reduce((n, [a, kv]) => n + Object.entries(kv).filter(([kn, val]) => current[a]?.[kn] !== val).length, 0);
  const baseline = full.find(r => r.name === cut[0]?.name);
  const shortLands = measuredLands !== null && measuredLands < target.landsPerHour;
  const shortGreens = measuredGreens !== null && measuredGreens < target.greensPerHour;
  const reverted = new Set<string>();
  for (const row of i.rows) {
    if (row.type !== 'verify' || row.verdict !== 'reverted') continue;
    const age = i.now.getTime() - Date.parse(row.at);
    if (!(age >= 0 && age < policy.delegation.revertedCooldownH * 60 * MIN)) continue;
    const rec = i.rows.find(r => r.type === 'calibration' && r.id === row.calibration);
    if (rec?.type === 'calibration') for (const [owner, knobs] of Object.entries(rec.diff ?? {})) for (const knob of Object.keys(knobs)) reverted.add(`${owner}.${knob}`);
  }
  const eligible = full.filter(plan => {
    const changed = Object.entries(plan.knobs).flatMap(([owner, knobs]) => Object.entries(knobs).filter(([knob, val]) => current[owner]?.[knob] !== val).map(([knob]) => `${owner}.${knob}`));
    const reasons = [];
    if (baseline && ((shortLands && plan.lands.mean < baseline.lands.mean) || (shortGreens && plan.greens.mean < baseline.greens.mean))) reasons.push('simulated-shortfall-decrease');
    if (changed.some(knob => reverted.has(knob))) reasons.push('recently-reverted');
    if (reasons.length) facts.push({ name: 'filtered', value: `${plan.name}: ${reasons.join(', ')}`, source: `${i.sources.ledger} ⊕ sim-world` });
    return reasons.length === 0;
  });
  const best = [...eligible].sort((a, b) => score(b.lands.mean, b.greens.mean) - score(a.lands.mean, a.greens.mean) || nChanges(a.knobs) - nChanges(b.knobs))[0] ?? null;

  // (7) diff and a realistic target
  const diff: Record<string, Record<string, { from: number; to: number }>> = {};
  if (best) for (const [a, kv] of Object.entries(best.knobs)) for (const [kn, val] of Object.entries(kv)) { const from = current[a]?.[kn]; if (typeof from === 'number' && from !== val) (diff[a] ??= {})[kn] = { from, to: val }; }
  const targets = best ? { landsPerHour: Math.min(target.landsPerHour, Math.floor(best.lands.mean)), greensPerHour: Math.min(target.greensPerHour, Math.floor(best.greens.mean)) } : target;
  const realistic = targets.landsPerHour === target.landsPerHour && targets.greensPerHour === target.greensPerHour;
  if (best) facts.push({ name: '목표 현실성', value: realistic ? '최선안이 목표에 닿음' : `최선안 상한 착지 ${best.lands.mean}·초록 ${best.greens.mean} < 목표 — 목표 ${targets.landsPerHour}·${targets.greensPerHour} 로 조정 또는 병목 처방`, source: `sim-world ${dr.engine} 시드 ${dr.seeds.join(',')}` });

  const why = `병목 ${bottleneck.stage}(${bottleneck.from}) · 실측 착지 ${measuredLands ?? '?'}/${target.landsPerHour} · 초록 ${measuredGreens ?? '?'}/${target.greensPerHour}${effect && effect.deltaPct !== null ? ` · 직전 국면 효과 ${effect.deltaPct >= 0 ? '+' : ''}${effect.deltaPct}%` : ''}${best ? ` · 최선 «${best.name}» 착지 ${best.lands.mean}±${best.lands.sd} 초록 ${best.greens.mean}±${best.greens.sd}` : ''}`;
  const sig = diffSig({ phase: active.phase, diff });
  const atReject = (time: string): number | null => {
    const previous = i.verdicts.filter(v => Date.parse(v.at) <= Date.parse(time) && typeof v.lands === 'number').at(-1);
    return previous?.lands ?? null;
  };
  // No named bottleneck = no reason to move a knob: the row is kept, no card asks for a decision (12-23 BRD.evidence_cmd_share for «?»).
  const noCause = bottleneck.stage === '?';
  const suppressed = noCause || suppressedByRecentReject(i.rows, sig, { current: atReject(at), at: atReject }, i.now, policy);
  if (suppressed) facts.push({ name: 'suppressed', value: noCause ? `no named bottleneck · ${bottleneck.from}` : `rejected-recently · ${sig}`, source: `${i.sources.ledger} ⊕ ${i.sources.verdicts} · calibration.rejected_resend_quiet_h` });
  const row: CalibrationRow = { v: 1, id: rowId('calibration', at), type: 'calibration', at, by: policy.calibrator, why, decision: suppressed ? 'suppressed' : 'recommended', phase: active.phase,
    facts, bottleneck, effect, plans: results, best: best?.name ?? null, diff, targets };
  return { row, table: renderCalibration(row) };
}

export function renderCalibration(r: CalibrationRow): string {
  const out = [`[보정 · ${r.by} 기안 · 결정 ${r.decision}] ${r.id} · 국면 ${r.phase}`, '근거표'];
  for (const f of r.facts ?? []) out.push(`  ${f.name.padEnd(22)} ${f.value}   ← ${f.source}`);
  out.push('안별 비교 (sim-world · 평균±표준편차)');
  out.push('  안                                   착지/h        초록/h        병목      시드');
  for (const p of r.plans ?? []) out.push(`  ${(p.name === r.best ? '★ ' : '  ')}${p.name.padEnd(34)} ${`${p.lands.mean}±${p.lands.sd}`.padEnd(13)} ${`${p.greens.mean}±${p.greens.sd}`.padEnd(13)} ${p.bottleneck.padEnd(9)} ${p.prefilterOnly ? `${p.seeds.join(',')}(1차 거르기)` : p.seeds.join(',')}`);
  const d = Object.entries(r.diff ?? {}).flatMap(([a, kv]) => Object.entries(kv).map(([k, v]) => `${a}.${k} ${v.from}→${v.to}`));
  out.push(`제안 diff: ${d.length ? d.join(' · ') : '없음(지금 값 유지)'}${r.targets ? ` · 목표 ${r.targets.landsPerHour}/${r.targets.greensPerHour}` : ''}`);
  if (r.decision === 'recommended') out.push(`결정(OP): eln phase calibrate --adopt ${r.id}  · 기각: eln phase calibrate --reject ${r.id} --why "<이유>"`);
  return out.join('\n');
}
