/**
 * KPI-TARGET-CAPACITY-AUTOSCALE (0.4.5 P0 · 대표 12-04 17:25 crown D-20261204-1725 «기준을 OP 가 내리면 수호자·COS 가 알아서 전체 용량을
 * 올려야 한다») — node bodies of the `kpi-capacity-autoscale` graph (graphs/triggers/kpi-capacity-autoscale.yaml). Every number:
 * graphs/policies/kpi-capacity-autoscale.yaml · targets: graphs/policies/throughput-targets.yaml.
 *
 *   measure (code)      targets ⊕ measured lands/greens per hour (kit/stage-slots measuredThroughput) ⊕ the guardian's stage-slots
 *                       snapshot (cap · waitPerSlot · blocked) ⊕ the FAST window ⊕ land refusals in the window ⊕ spot room → facts.json
 *   verify  (verify)    the previous hour's row: did the measured value its actions served rise by gain_min? → no-gain streak ·
 *                       outcome autopsy when the streak reaches autopsy.no_gain_runs
 *   autopsy (code)      cause = binding stage · block · top land refusals → one incident to the stage owner (coordinator COS)
 *   decide  (decision)  rule proposal (accelerate | spot | card | owner-call | hold) ⊕ Jev closed choice among the allowed ones
 *                       (site guardian.kpi-capacity) · Jev away → rule · hold always carries its reason
 *   card    (hitl)      beyond policy → one decision card (eln decisions raise · category money) — never an action · then act runs the free levers
 *   act     (code)      FAST window (phase ACCEL) open/renew · spot ask file for guardian-spot-workers · owner incident
 *   report  (code)      one ledger row per run (target · measured · deficit · binding · actions · no-action reason · prev result) ⊕
 *                       last.json (the graph goal) ⊕ guardian kpi-capacity.json (KPI lands_per_hour_deficit)
 *
 * 세 얼굴: 관측 = facts.json · decision.json · ledger.jsonl · kpi-capacity.json / 판단 근거 = the policy ⊕ the stage snapshot ⊕ Jev
 *          probabilities / 수복과 인계 = levers inside the budget guards · beyond → card · no gain twice → autopsy incident to the owner.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resRoot } from './burst.js';
import { kitJevAsk, type JevAsk } from './vm-autoscale.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIN = 60_000; // not-policy: one minute in ms
export const kpiCapacityPolicyPath = (repo = resolve(HERE, '..', '..')): string => join(repo, 'graphs', 'policies', 'kpi-capacity-autoscale.yaml');

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type TargetKey = 'lands_per_hour' | 'greens_per_hour';
export interface KpiCapacityPolicy {
  measure: { maxAgeMin: number; refusalWindowMin: number; refusalTop: number };
  waitPerSlotTarget: number;
  serves: Record<TargetKey, string[]>;
  levers: { accelerate: { windowMin: number; renewLeftMin: number }; spot: { extra: number; ttlMin: number }; ownerCall: { refusalShareMin: number; coordinator: string; severity: string } };
  card: { to: string; everyH: number };
  verify: { gainMin: number; minAgeMin: number };
  autopsy: { noGainRuns: number };
  decide: { jevSite: string; ruleFallback: boolean };
}
type Rec = Record<string, unknown>;
const bad = (m: string): never => { throw new Error(`kpi-capacity-autoscale policy: ${m}`); };
const rec = (v: unknown, w: string): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? v as Rec : bad(`${w} must be a mapping`));
const num = (o: Rec, k: string, w: string): number => { const v = o[k]; return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : bad(`${w}.${k} must be a non-negative number`); };
const str = (o: Rec, k: string, w: string): string => { const v = o[k]; return typeof v === 'string' && v ? v : bad(`${w}.${k} must be a non-empty string`); };
const list = (v: unknown, w: string): string[] => (Array.isArray(v) && v.every(x => typeof x === 'string' && x) ? v as string[] : bad(`${w} must be a string list`));

/** Strict loader — a missing or malformed number throws (the graph fails; it never acts on guessed numbers). */
export function parseKpiCapacityPolicy(text: string): KpiCapacityPolicy {
  const d = rec(parseYaml(text), 'root');
  const m = rec(d.measure, 'measure'); const s = rec(d.serves, 'serves'); const l = rec(d.levers, 'levers');
  const acc = rec(l.accelerate, 'levers.accelerate'); const sp = rec(l.spot, 'levers.spot'); const oc = rec(l.owner_call, 'levers.owner_call');
  const c = rec(d.card, 'card'); const v = rec(d.verify, 'verify'); const a = rec(d.autopsy, 'autopsy'); const de = rec(d.decide, 'decide');
  if (typeof de.rule_fallback !== 'boolean') bad('decide.rule_fallback must be a boolean');
  return {
    measure: { maxAgeMin: num(m, 'max_age_min', 'measure'), refusalWindowMin: num(m, 'refusal_window_min', 'measure'), refusalTop: num(m, 'refusal_top', 'measure') },
    waitPerSlotTarget: num(d, 'wait_per_slot_target', 'root'),
    serves: { lands_per_hour: list(s.lands_per_hour, 'serves.lands_per_hour'), greens_per_hour: list(s.greens_per_hour, 'serves.greens_per_hour') },
    levers: {
      accelerate: { windowMin: num(acc, 'window_min', 'levers.accelerate'), renewLeftMin: num(acc, 'renew_left_min', 'levers.accelerate') },
      spot: { extra: num(sp, 'extra', 'levers.spot'), ttlMin: num(sp, 'ttl_min', 'levers.spot') },
      ownerCall: { refusalShareMin: num(oc, 'refusal_share_min', 'levers.owner_call'), coordinator: str(oc, 'coordinator', 'levers.owner_call'), severity: str(oc, 'severity', 'levers.owner_call') },
    },
    card: { to: str(c, 'to', 'card'), everyH: num(c, 'every_h', 'card') },
    verify: { gainMin: num(v, 'gain_min', 'verify'), minAgeMin: num(v, 'min_age_min', 'verify') },
    autopsy: { noGainRuns: num(a, 'no_gain_runs', 'autopsy') },
    decide: { jevSite: str(de, 'jev_site', 'decide'), ruleFallback: de.rule_fallback as boolean },
  };
}
export function loadKpiCapacityPolicy(path = kpiCapacityPolicyPath()): KpiCapacityPolicy { return parseKpiCapacityPolicy(readFileSync(path, 'utf8')); }

// ── facts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface StageFact { stage: string; cap: number | null; waitPerSlot: number | null; blocked: string | null; why: string; owner: string | null }
export interface SpotRoom { live: number; maxWorkers: number; paceUsd: number | null; budgetUsd: number | null }
export interface CapacityFacts {
  at: string;
  target: { lands: number; greens: number };
  measured: { lands: number | null; greens: number | null; from: string };
  stages: StageFact[];
  fast: { until: string; by: string } | null;
  land: { landed: number; refused: number; top: Array<{ cls: string; n: number }> };
  spot: SpotRoom | null;
}
export interface Binding { stage: string; block: string | null; waitPerSlot: number; serves: TargetKey; owner: string | null; why: string }

/**
 * KPI-MEASURE-GIT-FIRST (12-04 18:43 실측: git 13 lands/h · `eln fed kpi` «landed/h 0» — the pulse throughput row stopped at 08:06Z when
 * op-pulse's measure node began timing out at 120 s on the loaded HQ; the fact ledger holds no land facts). Lands: main's first-parent
 * git log (primary · every landing path) › the pulse row (≤ max_age) › the land graph's own signal rows (graph lands only) › null.
 * Greens: the pulse row (≤ max_age) › the fact ledger's green facts (cells set green write one) › null. Never a stale writer's 0.
 */
export function pickMeasured(i: { git: number | null; pulse: { lands: number | null; greens: number | null; from: string }; factGreens: number | null }): CapacityFacts['measured'] {
  const pulseFresh = i.pulse.from.startsWith('pulse');
  const lands = i.git !== null ? i.git : i.pulse.lands;
  const landsFrom = i.git !== null ? 'git origin/main 1h' : i.pulse.lands !== null ? i.pulse.from : 'unmeasured';
  const greens = pulseFresh && i.pulse.greens !== null ? i.pulse.greens : i.factGreens;
  const greensFrom = pulseFresh && i.pulse.greens !== null ? i.pulse.from : i.factGreens !== null ? 'fact ledger greens 1h' : 'unmeasured';
  return { lands, greens, from: `lands ${landsFrom} · greens ${greensFrom}` };
}

export const deficitOf = (f: Pick<CapacityFacts, 'target' | 'measured'>): { lands: number | null; greens: number | null } => ({
  lands: f.measured.lands === null ? null : Math.max(0, f.target.lands - f.measured.lands),
  greens: f.measured.greens === null ? null : Math.max(0, f.target.greens - f.measured.greens),
});

/** The binding stage: among the stages serving a target in deficit, the one whose queue per slot is highest above the bar. */
export function bindingStage(f: CapacityFacts, pol: KpiCapacityPolicy): Binding | null {
  const def = deficitOf(f);
  let best: Binding | null = null;
  for (const key of ['lands_per_hour', 'greens_per_hour'] as const) {
    const d = key === 'lands_per_hour' ? def.lands : def.greens;
    if (!d) continue;
    for (const name of pol.serves[key]) {
      const s = f.stages.find(x => x.stage === name);
      if (!s || s.waitPerSlot === null || s.waitPerSlot <= pol.waitPerSlotTarget) continue;
      if (!best || s.waitPerSlot > best.waitPerSlot) best = { stage: name, block: s.blocked, waitPerSlot: s.waitPerSlot, serves: key, owner: s.owner, why: s.why };
    }
  }
  return best;
}

/** ACCEL-PIN-NO-SHORTEN: the FAST window in force = the later of the window file and the phase ledger's FAST phase (null = none). */
export function longerFast(file: { until: string; by: string } | null, phase: { until: string; by: string } | null): { until: string; by: string } | null {
  const pick = (x: { until: string; by: string } | null) => (x && Number.isFinite(Date.parse(x.until)) ? { until: x.until, by: x.by } : null);
  const a = pick(file), b = pick(phase);
  return a && b ? (Date.parse(b.until) > Date.parse(a.until) ? b : a) : a ?? b;
}

/** Minutes left on the FAST window (0 = none). */
export const fastLeftMin = (f: CapacityFacts, now: Date): number => (f.fast ? Math.max(0, Math.round((Date.parse(f.fast.until) - now.getTime()) / MIN)) : 0);

/** Land refusals outnumber lands enough that capacity is not the cause — the stage owner is called. */
export function ownerCallDue(f: CapacityFacts, pol: KpiCapacityPolicy): boolean {
  const def = deficitOf(f);
  const attempts = f.land.landed + f.land.refused;
  return !!def.lands && attempts > 0 && f.land.refused / attempts >= pol.levers.ownerCall.refusalShareMin;
}

export type Choice = 'accelerate' | 'spot' | 'card' | 'owner-call' | 'hold';
export interface RuleProposal { choice: Choice; why: string; binding: Binding | null; accelerate: boolean; ownerCall: boolean; cardKey: string | null }

/** The rule: behind → FAST (free) ⊕ the binding stage's lever (host room → spot · a policy ceiling → card) ⊕ owner call on refusals. */
export function ruleProposal(f: CapacityFacts, pol: KpiCapacityPolicy, now: Date): RuleProposal {
  const def = deficitOf(f);
  if (def.lands === null && def.greens === null) return { choice: 'hold', why: `unmeasured — no throughput row ≤ ${pol.measure.maxAgeMin}분 (${f.measured.from})`, binding: null, accelerate: false, ownerCall: false, cardKey: null };
  if (!def.lands && !def.greens) return { choice: 'hold', why: `on target — lands ${f.measured.lands}/${f.target.lands} · greens ${f.measured.greens ?? '?'}/${f.target.greens}`, binding: null, accelerate: false, ownerCall: false, cardKey: null };
  const binding = bindingStage(f, pol);
  const accelerate = fastLeftMin(f, now) < pol.levers.accelerate.renewLeftMin;
  const ownerCall = ownerCallDue(f, pol);
  const b = binding ? `${binding.stage} ${binding.waitPerSlot}/slot (${binding.block ?? 'queue'})` : 'no stage queue binds';
  if (binding?.block === 'host-room') {
    const s = f.spot;
    const over = !s ? 'spot facts unreadable' : s.live >= s.maxWorkers ? `spot ${s.live} ≥ max_workers ${s.maxWorkers}` : s.paceUsd !== null && s.budgetUsd !== null && s.paceUsd > s.budgetUsd ? `spot pace $${Math.round(s.paceUsd)} > budget $${Math.round(s.budgetUsd)}` : null;
    if (over) return { choice: 'card', why: `${b} · ${over} — beyond policy`, binding, accelerate, ownerCall, cardKey: `host-room:${binding.stage}` };
    return { choice: 'spot', why: `${b} · spot ${s!.live}/${s!.maxWorkers} within budget → ask +${pol.levers.spot.extra}`, binding, accelerate, ownerCall, cardKey: null };
  }
  // a policy ceiling: the ACCEL phase lifts the knob ceilings (review); a ceiling still binding under an open window = policy change
  if (binding?.block === 'ceiling' && !accelerate) return { choice: 'card', why: `${b} · still at its ceiling under FAST/ACCEL — raising the ceiling is a policy change`, binding, accelerate, ownerCall, cardKey: `ceiling:${binding.stage}` };
  if (accelerate) return { choice: 'accelerate', why: `behind (${def.lands ? `lands −${def.lands}` : ''}${def.lands && def.greens ? ' · ' : ''}${def.greens ? `greens −${def.greens}` : ''}) · ${b} → FAST/ACCEL`, binding, accelerate, ownerCall, cardKey: null };
  if (ownerCall) return { choice: 'owner-call', why: `${b} · land refusals ${f.land.refused}/${f.land.landed + f.land.refused} (${f.land.top.map(t => `${t.cls}×${t.n}`).join(' · ')}) — supply, not capacity`, binding, accelerate, ownerCall, cardKey: null };
  return { choice: 'hold', why: `behind but ${b} · FAST open ${fastLeftMin(f, now)}분 · refusals ${f.land.refused}/${f.land.landed + f.land.refused} under ${pol.levers.ownerCall.refusalShareMin} — no lever left this hour (verify next hour)`, binding, accelerate, ownerCall, cardKey: null };
}

export interface CapacityDecision extends RuleProposal { decidedBy: 'rule' | 'jev' | 'rule-fallback' | 'jev-low-confidence'; rule: Choice; confidence: number | null; jev?: unknown }

/** Jev picks among the allowed choices (the rule's choice ⊕ hold) · away / low / off-menu → the rule stands. */
export async function decideCapacity(f: CapacityFacts, pol: KpiCapacityPolicy, now: Date, ask: JevAsk | null): Promise<CapacityDecision> {
  const r = ruleProposal(f, pol, now);
  if (r.choice === 'hold' || !ask) return { ...r, decidedBy: 'rule', rule: r.choice, confidence: null };
  const allowed = [r.choice, 'hold'];
  const res = await ask({ target: f.target, measured: f.measured, deficit: deficitOf(f), binding: r.binding, fastLeftMin: fastLeftMin(f, now), land: f.land, spot: f.spot, rule: { choice: r.choice, why: r.why }, allowed });
  if (!res.ok) return pol.decide.ruleFallback ? { ...r, decidedBy: 'rule-fallback', rule: r.choice, confidence: null, jev: { ok: false, reason: res.reason } }
    : { ...r, choice: 'hold', why: `Jev ${res.reason} · rule fallback off`, decidedBy: 'rule-fallback', rule: r.choice, confidence: null };
  let word: string | null = null; let p = 0;
  for (const [w, v] of Object.entries(res.probabilities)) if (Number.isFinite(v) && v > p) { word = w; p = v; }
  if (!word || p < res.threshold || !allowed.includes(word)) return { ...r, decidedBy: 'jev-low-confidence', rule: r.choice, confidence: p, jev: { probabilities: res.probabilities, model: res.model } };
  if (word === 'hold') return { ...r, choice: 'hold', accelerate: false, why: `Jev hold ${p.toFixed(2)} over rule ${r.choice} (${r.why})`, decidedBy: 'jev', rule: r.choice, confidence: p, jev: { probabilities: res.probabilities, model: res.model } };
  return { ...r, decidedBy: 'jev', rule: r.choice, confidence: p, jev: { probabilities: res.probabilities, model: res.model } };
}

// ── ledger / verify ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface LedgerRow {
  at: string; target: { lands: number; greens: number }; measured: { lands: number | null; greens: number | null; from: string };
  deficit: { lands: number | null; greens: number | null }; binding: Binding | null; choice: Choice; decidedBy: string;
  actions: string[]; noAction: string | null; served: TargetKey | null;
  prevResult: { prevAt: string; served: TargetKey; before: number | null; after: number | null; gain: boolean | null } | null;
  noGainStreak: number; autopsy?: { cause: string; owner: string | null; incident: string } | null;
}

export function readLedger(path: string): LedgerRow[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as LedgerRow]; } catch { return []; } });
}

/** The previous acted row judged against now: gain = the value it served rose by gain_min · null = not judgeable (unmeasured / too young). */
export function judgePrev(prev: LedgerRow | undefined, f: CapacityFacts, pol: KpiCapacityPolicy, now: Date): { result: LedgerRow['prevResult']; streak: number } {
  if (!prev) return { result: null, streak: 0 };
  if (!prev.actions.length || !prev.served) return { result: null, streak: 0 };
  if ((now.getTime() - Date.parse(prev.at)) / MIN < pol.verify.minAgeMin) return { result: null, streak: prev.noGainStreak };
  const pick = (m: { lands: number | null; greens: number | null }) => (prev.served === 'lands_per_hour' ? m.lands : m.greens);
  const before = pick(prev.measured); const after = pick(f.measured);
  const gain = before === null || after === null ? null : after - before >= pol.verify.gainMin;
  return { result: { prevAt: prev.at, served: prev.served, before, after, gain }, streak: gain === false ? prev.noGainStreak + 1 : 0 };
}

// ── deps ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface IncidentInput { key: string; owner: string | null; coordinator: string; severity: string; detail: string; by: string; refs: string[] }
export interface CardInput { key: string; title: string; s: string; c: string; question: string; options: string[]; recommend: string; why: string }
export interface KpiCapacityDeps {
  now: Date; root: string; stateRoot: string; policy: KpiCapacityPolicy;
  /** targets (throughput-targets.yaml) */
  targets(): { lands: number; greens: number };
  /** measured per hour · null = unmeasured (never zero) */
  measured(): { lands: number | null; greens: number | null; from: string };
  /** the guardian's stage-slots snapshot (stages.<s>.{cap, blocked, why, kpi.waitPerSlot}) · null = unreadable */
  stageSnapshot(): Rec | null;
  /** stage → owner (stage-slots.yaml stages.<stage>.silence.owner) */
  stageOwners(): Record<string, string>;
  /** the open FAST window · null = none */
  fast(): { until: string; by: string } | null;
  /** land graph ledger rows since a time */
  landRows(sinceMs: number): Rec[];
  spot(): SpotRoom | null;
  jev: JevAsk | null;
  /** open/renew the FAST window (eln pulse fast) — true when it took */
  openFast(minutes: number, why: string): { ok: boolean; detail: string };
  raise(input: IncidentInput): string;
  raiseCard(card: CardInput): boolean;
}
type Out = Record<string, unknown> & { outcome: string };

const dirOf = (d: Pick<KpiCapacityDeps, 'root'>): string => join(d.root, 'kpi-capacity');
export const kpiCapacityLedgerPath = (root: string): string => join(root, 'kpi-capacity', 'ledger.jsonl');
/** The spot ask file read by guardian-spot-workers (src/res-graphs/spot-workers.ts nodeFacts). */
export const spotAskPath = (root: string): string => join(root, 'kpi-capacity', 'spot-ask.json');
export const guardianKpiPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'kpi-capacity.json');
function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
function writeJson(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }
const BY = 'GUARDIAN';

/** A fresh spot ask (≤ ttl) · null = none. Read by guardian-spot-workers. */
export function readSpotAsk(root: string, now: Date): { stage?: string; extra: number; why: string; until: string; minMemGb?: number } | null {
  const a = readJson<{ stage?: unknown; extra?: unknown; why?: unknown; until?: unknown; minMemGb?: unknown } | null>(spotAskPath(root), null);
  if (!a || typeof a.extra !== 'number' || typeof a.until !== 'string' || !(Date.parse(a.until) > now.getTime())) return null;
  return { ...(typeof a.stage === 'string' ? { stage: a.stage } : {}), extra: a.extra, why: typeof a.why === 'string' ? a.why : '', until: a.until,
    ...(typeof a.minMemGb === 'number' && Number.isFinite(a.minMemGb) && a.minMemGb > 0 ? { minMemGb: a.minMemGb } : {}) };
}

export function landTally(rows: readonly Rec[], top: number): CapacityFacts['land'] {
  let landed = 0; const by: Record<string, number> = {};
  for (const r of rows) {
    if (r.event === 'landed') landed += 1;
    else if (r.event === 'refused' || (r.event === 'decision' && r.action === 'refuse')) { const c = typeof r.cls === 'string' ? r.cls : 'unknown'; by[c] = (by[c] ?? 0) + 1; }
  }
  const refused = Object.values(by).reduce((a, b) => a + b, 0);
  return { landed, refused, top: Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, top).map(([cls, n]) => ({ cls, n })) };
}

// ── nodes ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeMeasure(d: KpiCapacityDeps): Out {
  const snap = d.stageSnapshot(); const owners = d.stageOwners();
  const stagesRec = (snap?.stages && typeof snap.stages === 'object' ? snap.stages : {}) as Record<string, Rec>;
  const stages: StageFact[] = Object.entries(stagesRec).map(([stage, s]) => {
    const kpi = (s.kpi ?? {}) as Rec;
    return { stage, cap: typeof s.cap === 'number' ? s.cap : null, waitPerSlot: typeof kpi.waitPerSlot === 'number' ? kpi.waitPerSlot : null,
      blocked: typeof s.blocked === 'string' ? s.blocked : null, why: typeof s.why === 'string' ? s.why.slice(0, 200) : '', owner: owners[stage] ?? null };
  });
  const facts: CapacityFacts = {
    at: d.now.toISOString(), target: d.targets(), measured: d.measured(), stages, fast: d.fast(),
    land: landTally(d.landRows(d.now.getTime() - d.policy.measure.refusalWindowMin * MIN), d.policy.measure.refusalTop), spot: d.spot(),
  };
  writeJson(join(dirOf(d), 'facts.json'), facts);
  if (facts.measured.lands === null && facts.measured.greens === null) return { outcome: 'stale', why: `unmeasured (${facts.measured.from})` };
  return { outcome: 'ok', lands: facts.measured.lands, greens: facts.measured.greens, stages: stages.length };
}

const factsOf = (d: KpiCapacityDeps): CapacityFacts | null => readJson<CapacityFacts | null>(join(dirOf(d), 'facts.json'), null);

export function nodeVerify(d: KpiCapacityDeps): Out {
  const f = factsOf(d);
  if (!f) return { outcome: 'error', error: 'no facts' };
  const prev = readLedger(kpiCapacityLedgerPath(d.root)).at(-1);
  const { result, streak } = judgePrev(prev, f, d.policy, d.now);
  writeJson(join(dirOf(d), 'verify.json'), { ts: d.now.toISOString(), prevResult: result, noGainStreak: streak });
  return { outcome: streak >= d.policy.autopsy.noGainRuns ? 'autopsy' : 'ok', prevResult: result, noGainStreak: streak };
}

export function nodeAutopsy(d: KpiCapacityDeps): Out {
  const f = factsOf(d); const prev = readLedger(kpiCapacityLedgerPath(d.root)).at(-1);
  if (!f) return { outcome: 'error', error: 'no facts' };
  const b = bindingStage(f, d.policy) ?? prev?.binding ?? null;
  const stage = b?.stage ?? 'land';
  const owner = f.stages.find(s => s.stage === stage)?.owner ?? null;
  const v = readJson<{ noGainStreak?: number }>(join(dirOf(d), 'verify.json'), {});
  const cause = b
    ? `${stage} ${b.waitPerSlot}/slot (${b.block ?? 'queue'}) still binds after ${v.noGainStreak ?? '?'} acted hours`
    : `no stage queue binds — supply: land refusals ${f.land.refused}/${f.land.landed + f.land.refused} (${f.land.top.map(t => `${t.cls}×${t.n}`).join(' · ') || 'none'})`;
  const detail = `[수호자 · 용량 부검] 목표 착지 ${f.target.lands}/h · 초록 ${f.target.greens}/h · 실측 ${f.measured.lands ?? '?'} · ${f.measured.greens ?? '?'} — ${cause} · 시도: ${prev?.actions.join(' · ') || '없음'} · 원인·행동·기한(다음 정각) 회신은 원장 한 줄로`;
  const incident = d.raise({ key: `kpi-capacity-no-gain:${stage}`, owner, coordinator: d.policy.levers.ownerCall.coordinator, severity: d.policy.levers.ownerCall.severity, detail, by: BY, refs: ['KPI-TARGET-CAPACITY-AUTOSCALE'] });
  writeJson(join(dirOf(d), 'autopsy.json'), { ts: d.now.toISOString(), cause, owner, incident });
  return { outcome: 'ok', cause, owner, incident };
}

export async function nodeDecide(d: KpiCapacityDeps): Promise<Out> {
  const f = factsOf(d);
  if (!f) return { outcome: 'error', error: 'no facts' };
  const dec = await decideCapacity(f, d.policy, d.now, d.jev);
  writeJson(join(dirOf(d), 'decision.json'), { ts: d.now.toISOString(), ...dec });
  return { outcome: dec.choice, why: dec.why, decidedBy: dec.decidedBy };
}

const decisionOf = (d: KpiCapacityDeps): (CapacityDecision & { ts: string }) | null => readJson<(CapacityDecision & { ts: string }) | null>(join(dirOf(d), 'decision.json'), null);

/** The levers. Every action returns one line for the ledger; a failed lever is a line too (never silent). */
export function nodeAct(d: KpiCapacityDeps): Out {
  const dec = decisionOf(d); const f = factsOf(d);
  if (!dec || !f) return { outcome: 'fail', why: 'no decision on file' };
  const card = readJson<{ ts?: string; lines?: string[] } | null>(join(dirOf(d), 'card.json'), null);
  const lines: string[] = card?.ts && card.ts >= dec.ts && Array.isArray(card.lines) ? [...card.lines] : []; let ok = true;
  const why = `KPI-TARGET-CAPACITY · ${dec.why}`.slice(0, 180);
  if (dec.accelerate || dec.choice === 'accelerate') {
    const r = d.openFast(d.policy.levers.accelerate.windowMin, why);
    lines.push(`fast:${r.ok ? 'open' : 'refused'} ${d.policy.levers.accelerate.windowMin}m${r.ok ? '' : ` (${r.detail.slice(0, 80)})`}`); ok &&= r.ok;
  }
  if (dec.choice === 'spot' && dec.binding) {
    const until = new Date(d.now.getTime() + d.policy.levers.spot.ttlMin * MIN).toISOString();
    writeJson(spotAskPath(d.root), { at: d.now.toISOString(), extra: (f.spot?.live ?? 0) + d.policy.levers.spot.extra, until, why: `kpi-capacity ${dec.binding.stage} host-room`, by: BY });
    lines.push(`spot:ask want ${(f.spot?.live ?? 0) + d.policy.levers.spot.extra} until ${until.slice(11, 16)}Z (guardian-spot-workers keeps the budget guards)`);
  }
  if (dec.ownerCall || dec.choice === 'owner-call') {
    const stage = 'land'; // the refusal evidence is the land graph's — its owner answers it, whatever stage binds the queue
    const owner = f.stages.find(s => s.stage === stage)?.owner ?? null;
    const detail = `[수호자 · 용량] 착지 ${f.measured.lands ?? '?'}/${f.target.lands}/h — 용량이 아니라 공급: 착지 거절 ${f.land.refused}/${f.land.landed + f.land.refused} (${f.land.top.map(t => `${t.cls}×${t.n}`).join(' · ')}) · 원인·행동·기한(다음 정각)을 원장 한 줄로`;
    const out = d.raise({ key: `kpi-capacity-supply:${stage}`, owner, coordinator: d.policy.levers.ownerCall.coordinator, severity: d.policy.levers.ownerCall.severity, detail, by: BY, refs: ['KPI-TARGET-CAPACITY-AUTOSCALE'] });
    lines.push(`owner-call:${owner ?? '?'}→${d.policy.levers.ownerCall.coordinator} ${out}`);
  }
  writeJson(join(dirOf(d), 'act.json'), { ts: d.now.toISOString(), lines, ok });
  return { outcome: ok ? 'ok' : 'fail', actions: lines };
}

/** Beyond policy → one decision card per key per card.every_h (never an action). */
export function nodeCard(d: KpiCapacityDeps): Out {
  const dec = decisionOf(d); const f = factsOf(d);
  if (!dec || !f || !dec.cardKey) return { outcome: 'ok', why: 'no card on the decision' };
  const seenPath = join(dirOf(d), 'cards.json');
  const seen = readJson<Record<string, string>>(seenPath, {});
  const last = seen[dec.cardKey] ? Date.parse(seen[dec.cardKey]!) : NaN;
  const lines: string[] = [];
  if (Number.isFinite(last) && d.now.getTime() - last < d.policy.card.everyH * 60 * MIN) lines.push(`card:${dec.cardKey} already raised ${seen[dec.cardKey]!.slice(11, 16)}Z`);
  else {
    const ok = d.raiseCard({
      key: dec.cardKey,
      title: `[수호자 · 용량] ${dec.binding?.stage ?? '?'} 증설이 정책 밖 — 착지 ${f.measured.lands ?? '?'}/${f.target.lands}/h`,
      s: `목표 착지 ${f.target.lands}/h · 초록 ${f.target.greens}/h · 실측 ${f.measured.lands ?? '?'} · ${f.measured.greens ?? '?'} · 묶인 단계 ${dec.binding?.stage ?? '?'} (${dec.binding?.block ?? '?'}).`,
      c: dec.why,
      question: `근거: kpi-capacity facts.json · stage-slots.json\n무엇이 바뀌나: ${dec.binding?.block === 'ceiling' ? `${dec.binding.stage} 상한(정책 값)을 올린다` : '예산 정책 밖 VM 을 더 쓴다'}\n기본값 시 결과: 그대로(용량 증설 없음)`,
      options: ['raise=올린다:정책 값을 올리는 PR', 'keep=유지:지금 정책 안에서만'],
      recommend: 'keep', why: 'beyond the budget/ceiling policy the guardian never acts alone',
    });
    if (ok) { seen[dec.cardKey] = d.now.toISOString(); writeJson(seenPath, seen); }
    lines.push(`card:${dec.cardKey} ${ok ? 'raised' : 'refused'}`);
  }
  // the free levers (FAST · owner call) still run after a card — edge card → act
  writeJson(join(dirOf(d), 'card.json'), { ts: d.now.toISOString(), lines });
  return { outcome: 'ok', actions: lines };
}

export function nodeReport(d: KpiCapacityDeps): Out {
  const f = factsOf(d);
  if (!f) return { outcome: 'error', error: 'no facts' };
  const fresh = <T extends { ts?: string }>(p: string): T | null => { const v = readJson<T | null>(p, null); return v?.ts && d.now.getTime() - Date.parse(v.ts) < 30 * MIN ? v : null; }; // not-policy: «this run» = written in the last 30 min
  const dec = fresh<CapacityDecision & { ts: string }>(join(dirOf(d), 'decision.json'));
  const act = fresh<{ ts: string; lines: string[] }>(join(dirOf(d), 'act.json'));
  const ver = fresh<{ ts: string; prevResult: LedgerRow['prevResult']; noGainStreak: number }>(join(dirOf(d), 'verify.json'));
  const aut = fresh<{ ts: string; cause: string; owner: string | null; incident: string }>(join(dirOf(d), 'autopsy.json'));
  const actions = act?.lines ?? [];
  const choice: Choice = dec?.choice ?? 'hold';
  const noAction = actions.length ? null : (dec?.why ?? `unmeasured (${f.measured.from})`);
  const row: LedgerRow = {
    at: d.now.toISOString(), target: f.target, measured: f.measured, deficit: deficitOf(f), binding: dec?.binding ?? null, choice, decidedBy: dec?.decidedBy ?? 'none',
    actions, noAction, served: actions.length ? (dec?.binding?.serves ?? (deficitOf(f).lands ? 'lands_per_hour' : 'greens_per_hour')) : null,
    prevResult: ver?.prevResult ?? null, noGainStreak: ver?.noGainStreak ?? 0, autopsy: aut ? { cause: aut.cause, owner: aut.owner, incident: aut.incident } : null,
  };
  mkdirSync(dirOf(d), { recursive: true });
  appendFileSync(kpiCapacityLedgerPath(d.root), `${JSON.stringify(row)}\n`);
  writeJson(join(dirOf(d), 'last.json'), { ts: row.at, choice, actions, noAction });
  writeJson(guardianKpiPath(d.stateRoot), { at: row.at, target: row.target, measured: row.measured, deficit: { lands: row.deficit.lands ?? 0, greens: row.deficit.greens ?? 0 }, choice, actions, noAction });
  return { outcome: 'ok', choice, actions: actions.length, noAction };
}

// ── live wiring (graph runner `cmd:` recipe) ───────────────────────────────────────────────────────────────────────
interface NodeContext { input?: { vars?: { stateRoot?: string; seatState?: string } } }

export function liveDeps(ctx: NodeContext = {}): KpiCapacityDeps {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { seatStateRoot } = require('../seat/seat-identity.js') as typeof import('../seat/seat-identity.js');
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const live = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
  const fastKit = require('../kit/stage-slots/fast.js') as typeof import('../kit/stage-slots/fast.js');
  const phaseLive = require('../kit/op-phase/live.js') as typeof import('../kit/op-phase/live.js');
  const { spawnElanousSync } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const seatState = ctx.input?.vars?.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  const stateRoot = ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const root = resRoot(seatState);
  const policy = loadKpiCapacityPolicy();
  const now = new Date();
  const eln = (args: string[]) => { const r = spawnElanousSync(args, { executable: 'eln', encoding: 'utf8', timeout: 60_000 }); return { ok: r.status === 0, out: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`.trim() }; };
  return {
    now, root, stateRoot, policy,
    targets: () => { const t = live.liveThroughputTargets(); return { lands: t.landsPerHour, greens: t.greensPerHour }; },
    measured: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kpi = require('../fed-state/kpi.js') as typeof import('../fed-state/kpi.js');
      const git = kpi.gitLandCount(new Date(now.getTime() - 60 * MIN), now);
      const pulse = live.measuredThroughput(stateRoot, live.readStageSignals(live.stageSignalsPath(stateRoot)), now.getTime(), policy.measure.maxAgeMin);
      const factGreens = (() => { try { return kpi.fedKpi({ window: '1h', now, gitLands: false }).aux.greens; } catch { return null; } })();
      return pickMeasured({ git, pulse, factGreens });
    },
    stageSnapshot: () => readJson<Rec | null>(live.stageSlotsSnapshotPath(stateRoot), null),
    stageOwners: () => {
      try {
        const doc = parseYaml(readFileSync(live.stageSlotsPolicyPath(), 'utf8')) as { stages?: Record<string, { silence?: { owner?: string } }> };
        return Object.fromEntries(Object.entries(doc.stages ?? {}).flatMap(([s, v]) => (typeof v?.silence?.owner === 'string' ? [[s, v.silence.owner]] : [])));
      } catch { return {}; }
    },
    // ACCEL-PIN-NO-SHORTEN: FAST is the phase now — the window file alone missed OP's long ACCEL hold and re-opened a 98-minute one
    fast: () => longerFast(fastKit.activeFast(fastKit.readFastState(stateRoot), now.getTime()), phaseLive.liveFastFromPhase(stateRoot, now.getTime())),
    landRows: (sinceMs) => {
      const p = join(stateRoot, 'land-graph', 'ledger.jsonl');
      if (!existsSync(p)) return [];
      return readFileSync(p, 'utf8').trim().split('\n').slice(-3000).flatMap(l => { try { const r = JSON.parse(l) as Rec; return typeof r.at === 'string' && Date.parse(r.at) >= sinceMs ? [r] : []; } catch { return []; } });
    },
    spot: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const sw = require('./spot-workers.js') as typeof import('./spot-workers.js');
        const pol = sw.loadSpotPolicy();
        const fleet = readJson<import('./spot-workers.js').SpotFleet>(join(root, 'spot-workers', 'fleet.json'), sw.emptyFleet());
        const facts = readJson<import('./spot-workers.js').SpotFacts | null>(join(root, 'spot-workers', 'facts.json'), null);
        return { live: fleet.workers.filter(w => sw.LIVE_SPOT.includes(w.state)).length, maxWorkers: pol.fleet.maxWorkers, paceUsd: facts ? sw.paceUsd(facts, fleet) : null, budgetUsd: sw.budgetUsd(pol) };
      } catch { return null; }
    },
    jev: kitJevAsk(policy.decide.jevSite),
    openFast: (minutes, why) => { const r = eln(['pulse', 'fast', '--for', `${minutes}m`, '--by', BY, '--why', why]); return { ok: r.ok, detail: r.out.slice(0, 200) }; },
    raise: (input) => {
      try {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
        const li = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
        /* eslint-enable @typescript-eslint/no-require-imports */
        const io = li.liveIncidentIo(stateRoot, li.msgStoreMail(BY));
        if (!io) return 'no-incident-io'; const r = k.raise(io, input, now); return r.error ? `${r.outcome} (${r.error.slice(0, 80)})` : r.outcome;
      } catch (e) { return `error ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`; }
    },
    raiseCard: (c) => eln(['decisions', 'raise', '--title', c.title, '--category', 'money', '--s', c.s, '--c', c.c, '--pending-question', c.question,
      ...c.options.flatMap(o => ['--option', o]), '--recommend', c.recommend, '--why', c.why, '--no-xcheck', 'guardian card from policy (kpi-capacity beyond policy)', '--agent', BY]).ok,
  };
}

export async function runKpiCapacityNode(command: string, d: KpiCapacityDeps): Promise<Out> {
  switch (command) {
    case 'measure': return nodeMeasure(d);
    case 'verify': return nodeVerify(d);
    case 'autopsy': return nodeAutopsy(d);
    case 'decide': return nodeDecide(d);
    case 'act': return nodeAct(d);
    case 'card': return nodeCard(d);
    case 'report': return nodeReport(d);
    default: return { outcome: 'error', error: `unknown kpi-capacity node: ${command}` };
  }
}

if (import.meta.main) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    console.log(JSON.stringify(await runKpiCapacityNode(process.argv[2] ?? '', liveDeps(ctx))));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
})();
