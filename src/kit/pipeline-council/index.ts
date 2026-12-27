// PIPELINE COUNCIL (COS-PIPELINE-COUNCIL · 0.4.12 P0 · 대표 12-10 21:1x) — the pure fold of COS's hourly pipeline meeting.
// Q: the whole-pipeline check a Claude OP subagent did by hand on 12-10 — as one COS meeting an hour, with the numbers and signals in
//    YAML only (graphs/policies/pipeline-council.yaml)?
// A: readings (per declared source) → signal verdicts → the stage table (red · green · unmeasured) → the front-most red stage →
//    one Rx to its rnr owner · next meeting: re-measure the open Rx → verified · improving (hold) · not down → ladder owner → COS → OP.
// 세 얼굴: 관측 = minutes.jsonl (one row per meeting · the whole table) ⊕ last-tick.json · 판단 근거 = the policy signals ⊕ rnr A ·
//   수복과 인계 = Rx rows (kit/elan-ledger rxRow shape) ⊕ the ladder mails ⊕ the OP first-class card ⊕ the COS stage-capacity door.
// No agent-specific supervisor: COS (graphs/loop-agents/steward-mail/agent.yaml) supervises the graph; this file has no I/O.

import type { ActsPolicy } from './acts.js';

export { verifyHandsOffNoClaudeDay } from './hands-off.js';
export type { HandsOffEvidence, HandsOffHour, HandsOffOwnerResponse, HandsOffPullRequest, HandsOffReport, HandsOffVerification } from './hands-off.js';

export const MINUTE = 60_000;

/** want = a KPI's own want instead of a literal: `<kpi>` = the liaison-map kpi_tree row · `<agent>/<kpi>` = that loop agent's
 *  agent.yaml kpis row (COUNCIL-STAGES-FLEET-RAIL-CAPACITY · policy YAML holds rules, the value lives with the KPI owner).
 *  Resolved at load (resolveWants) into `wantResolved` · a `$targets.<key>` want reads `targets.<key>` of the same source ·
 *  unresolved = unmeasured (never a default). want at_least W → red below W · want at_most W → red above W. */
export type WantBound = { at_least: number | string } | { at_most: number | string };
export type Bound = { at_least?: number; at_most?: number; below_path?: string; want?: string; wantResolved?: WantBound | null };
export interface CountSpec {
  at?: string;
  where?: Record<string, string | number | boolean>;
  empty?: string[];
  older_than_min?: { field: string; min: number };
  window_min?: { field: string; min: number };
}
export interface Measure {
  source: string; path?: string; count?: CountSpec;
  /** 1 when the picked value equals this · 0 otherwise · absent value = unmeasured */
  equals?: string | number | boolean;
  pending?: { event: string; cleared_by: string[]; field?: string };
  freshness?: { path: string; max_age_min: number };
}
export interface Condition { measure: Measure; red: Bound }
interface LandingImpact {
  blocked: Measure[];
  weight: number;
  decline?: { current: Measure; baseline: Measure; weight: number };
  exclude_when?: Condition[];
  exclude_reason?: string;
}
export interface SelectionSignal {
  binding_when?: Condition[];
  throughput_direct?: boolean;
  landing_impact?: LandingImpact;
}
export interface Signal extends SelectionSignal { id: string; stage: string; domain: string; all: Condition[]; action: string; capacity?: boolean; own_rx?: boolean }
export interface SourceSpec { kind: 'cli' | 'file' | 'last' | 'jsonl' | 'mtime'; argv?: string[]; path?: string }
export interface CouncilPolicy {
  meeting: { every_min: number; due_min: number; improve_ratio: number; hold_when_improving: number; autopsy_after_steps: number;
    unmeasured_escalate_after?: number; unmeasured_notice_to: string; source_timeout_ms: number; tail_bytes: number;
    /** COUNCIL-MUST-DECIDE: the same front red this many meetings in a row forces one chair line (owner · action · due). */
    same_red_decide: number; chair: string; undecided_to: string;
    /** SAME-ORDER-ONCE-A-DAY: hours an order without a result is not sent again · the share that counts as better. Absent = off. */
    same_order?: { bar_h: number; better_ratio: number } };
  /** COUNCIL-ACTS-NOT-WORDS: what the meeting does about its stuck stages (acts.ts). Absent = it only prescribes. */
  acts?: ActsPolicy;
  ladder: string[];
  stages: { id: string; label: string }[];
  sources: Record<string, SourceSpec>;
  signals: Signal[];
  doctor_stage_map: Record<string, string>;
  selection?: { no_improvement_after: number; impact_over_direct_ratio?: number };
}

/** One source read: a JSON value (cli · file · last), tail rows (jsonl) or an age in minutes (mtime) · ok false = unreadable. */
export interface Reading { ok: boolean; value?: unknown; rows?: Record<string, unknown>[]; ageMin?: number; error?: string }
export type Readings = Record<string, Reading>;

export interface SignalVerdict {
  id: string; stage: string; domain: string;
  /** true = every condition red · false = all conditions measured and some green · null = a condition unmeasured */
  red: boolean | null;
  values: (number | null)[];
  /** how far into red the first condition is (≥ 0 when red) — the «did it go down» yardstick */
  depth: number | null;
  binding?: string[];
  bindingUnmeasured?: boolean;
  misses?: number;
  landingImpact?: ReturnType<typeof assessLandingImpact>;
}
export interface StageRow { id: string; label: string; state: 'red' | 'green' | 'unmeasured' | 'none'; owner: string | null; red: string[]; unmeasured: string[]; prescription?: { red: string[]; owner: string | null } | null }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse the policy · every malformed field is named (a malformed policy is refused, never defaulted). */
export function parseCouncilPolicy(doc: unknown, rnrDomains?: ReadonlySet<string>): { policy: CouncilPolicy | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc) || doc.schema !== 'pipeline-council@1') return { policy: null, errors: ['schema must be pipeline-council@1'] };
  const m = isObj(doc.meeting) ? doc.meeting : {};
  for (const k of ['every_min', 'due_min', 'improve_ratio', 'hold_when_improving', 'autopsy_after_steps', 'source_timeout_ms', 'tail_bytes'])
    if (typeof m[k] !== 'number' || !Number.isFinite(m[k] as number) || (m[k] as number) < 0) errors.push(`meeting.${k} must be a number ≥ 0`);
  // COUNCIL-MUST-DECIDE: absent = the shipped rule (2). A present value that is not an integer ≥ 2 is refused, never defaulted.
  if (m.same_red_decide === undefined) m.same_red_decide = 2;
  else if (typeof m.same_red_decide !== 'number' || !Number.isInteger(m.same_red_decide) || (m.same_red_decide as number) < 2)
    errors.push('meeting.same_red_decide must be an integer ≥ 2');
  if (m.unmeasured_escalate_after !== undefined && (typeof m.unmeasured_escalate_after !== 'number' || !Number.isInteger(m.unmeasured_escalate_after) || (m.unmeasured_escalate_after as number) < 1))
    errors.push('meeting.unmeasured_escalate_after must be an integer ≥ 1');
  if (m.same_order !== undefined && !(isObj(m.same_order) && [m.same_order.bar_h, m.same_order.better_ratio].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)))
    errors.push('meeting.same_order needs bar_h and better_ratio > 0');
  if (m.chair === undefined) m.chair = 'TC';
  else if (typeof m.chair !== 'string' || !m.chair.trim()) errors.push('meeting.chair must name a seat');
  if (m.undecided_to === undefined) m.undecided_to = 'OP';
  else if (typeof m.undecided_to !== 'string' || !m.undecided_to.trim()) errors.push('meeting.undecided_to must name a seat');
  const ladder = Array.isArray(doc.ladder) ? doc.ladder.map(String) : [];
  if (ladder[0] !== 'owner' || ladder.length < 2) errors.push('ladder must start with owner and name at least one more holder');
  const stages = Array.isArray(doc.stages) ? doc.stages as { id: string; label: string }[] : [];
  if (!stages.length) errors.push('stages: at least one');
  const stageIds = new Set(stages.map(s => s.id));
  const sources = isObj(doc.sources) ? doc.sources as Record<string, SourceSpec> : {};
  for (const [id, s] of Object.entries(sources)) {
    if (!['cli', 'file', 'last', 'jsonl', 'mtime'].includes(s?.kind)) errors.push(`source ${id}: kind`);
    if (s?.kind === 'cli' ? !Array.isArray(s.argv) || !s.argv.length : typeof s?.path !== 'string') errors.push(`source ${id}: ${s?.kind === 'cli' ? 'argv' : 'path'}`);
  }
  const signals = Array.isArray(doc.signals) ? doc.signals as Signal[] : [];
  const seen = new Set<string>();
  for (const s of signals) {
    if (!s?.id || seen.has(s.id)) errors.push(`signal ${s?.id}: id missing or repeated`);
    seen.add(s?.id);
    if (!stageIds.has(s?.stage)) errors.push(`signal ${s?.id}: stage ${s?.stage} not declared`);
    if (!s?.domain || (rnrDomains && !rnrDomains.has(s.domain))) errors.push(`signal ${s?.id}: domain ${s?.domain} is not a liaison-map rnr domain`);
    if (!Array.isArray(s?.all) || !s.all.length) errors.push(`signal ${s?.id}: all needs a condition`);
    if (s?.binding_when !== undefined && !Array.isArray(s.binding_when)) errors.push(`signal ${s.id}: binding_when must be a list`);
    if (s?.throughput_direct !== undefined && typeof s.throughput_direct !== 'boolean') errors.push(`signal ${s.id}: throughput_direct must be boolean`);
    if (s?.own_rx !== undefined && typeof s.own_rx !== 'boolean') errors.push(`signal ${s.id}: own_rx must be boolean`);
    const impact = s?.landing_impact;
    if (impact && (!Array.isArray(impact.blocked) || !impact.blocked.length || !Number.isFinite(impact.weight) || impact.weight <= 0
      || (impact.decline && (!Number.isFinite(impact.decline.weight) || impact.decline.weight < 0))
      || (impact.exclude_when !== undefined && (!Array.isArray(impact.exclude_when) || !impact.exclude_reason)))) {
      errors.push(`signal ${s.id}: invalid landing_impact`);
    }
    if (impact) {
      const measures = [...(Array.isArray(impact.blocked) ? impact.blocked : []),
        ...(impact.decline ? [impact.decline.current, impact.decline.baseline] : [])];
      if (measures.some(m => !m?.source || !sources[m.source])) errors.push(`signal ${s.id}: landing_impact source not declared`);
    }
    for (const c of [...(Array.isArray(s?.all) ? s.all : []), ...(Array.isArray(s?.binding_when) ? s.binding_when : []),
      ...(Array.isArray(impact?.exclude_when) ? impact.exclude_when : [])]) {
      if (!c?.measure?.source || !sources[c.measure.source]) errors.push(`signal ${s.id}: source ${c?.measure?.source} not declared`);
      const fresh = c?.measure?.freshness;
      if (fresh !== undefined && (typeof fresh?.path !== 'string' || !fresh.path ||
        !Number.isFinite(fresh.max_age_min) || fresh.max_age_min < 0)) {
        errors.push(`signal ${s.id}: freshness requires a timestamp path and a nonnegative max_age_min`);
      }
      const b = c?.red ?? {};
      if ([b.at_least, b.at_most, b.below_path, b.want].filter(v => v !== undefined).length !== 1) errors.push(`signal ${s.id}: red needs exactly one of at_least · at_most · below_path · want`);
      if (b.want !== undefined && (typeof b.want !== 'string' || !/^([a-z0-9-]+\/)?[a-z][a-z0-9_]*$/u.test(b.want))) errors.push(`signal ${s.id}: want must be <kpi> or <agent>/<kpi>`);
    }
    if (!s?.action) errors.push(`signal ${s?.id}: action`);
  }
  const map = isObj(doc.doctor_stage_map) ? doc.doctor_stage_map as Record<string, string> : {};
  for (const [k, v] of Object.entries(map)) if (!stageIds.has(v)) errors.push(`doctor_stage_map.${k}: ${v} not a stage`);
  const selection = doc.selection as CouncilPolicy['selection'];
  if (doc.selection !== undefined && (!selection || !Number.isInteger(selection.no_improvement_after) || selection.no_improvement_after < 1)) {
    errors.push('selection.no_improvement_after must be a positive integer');
  }
  const ratio = selection?.impact_over_direct_ratio;
  if (ratio !== undefined && (!Number.isFinite(ratio) || ratio < 1)) {
    errors.push('selection.impact_over_direct_ratio must be a finite number ≥ 1');
  }
  if (errors.length) return { policy: null, errors };
  const acts = isObj(doc.acts) ? { ...m.same_order as object, ...doc.acts } as unknown as ActsPolicy : undefined; // one bar for orders and acts
  if (acts) for (const k of ['stages_max', 'check_min', 'run_by_min', 'bar_h', 'better_ratio', 'org_after'] as const)
    if (typeof acts[k] !== 'number' || !Number.isFinite(acts[k]) || acts[k] <= 0) return { policy: null, errors: [`acts.${k} must be a number > 0`] };
  return { policy: { ...(acts ? { acts } : {}), meeting: m as CouncilPolicy['meeting'], ladder, stages, sources, signals, doctor_stage_map: map, selection }, errors };
}

/** Dotted path · `name[k=v]` picks the first array row whose k equals v. */
export function pick(value: unknown, path: string): unknown {
  let cur: unknown = value;
  for (const part of path.split('.')) {
    const m = /^([^[]*)(?:\[([^=\]]+)=([^\]]*)\])?$/u.exec(part);
    if (!m) return undefined;
    if (m[1]) cur = isObj(cur) ? cur[m[1]] : undefined;
    if (m[2] !== undefined) cur = Array.isArray(cur) ? cur.find(row => isObj(row) && String(row[m[2]!]) === m[3]) : undefined;
    if (cur === undefined || cur === null) return cur;
  }
  return cur;
}

/** A value as a number: a number · an array's length · an object's key count · a boolean 1/0 · anything else null. */
export function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Array.isArray(v)) return v.length;
  if (isObj(v)) return Object.keys(v).length;
  return null;
}

const ageMinOf = (row: Record<string, unknown>, field: string, now: number): number | null => {
  const t = Date.parse(String(row[field] ?? ''));
  return Number.isFinite(t) ? (now - t) / MINUTE : null;
};

export function isFreshFact(at: unknown, now: number, maxAgeMin: number): boolean {
  const age = typeof at === 'string' ? (now - Date.parse(at)) / MINUTE : typeof at === 'number' ? (now - at) / MINUTE : NaN;
  return age >= 0 && age <= maxAgeMin;
}

export function measure(m: Measure, readings: Readings, now: number): number | null {
  const r = readings[m.source];
  if (!r?.ok) return null;
  if (m.freshness && !isFreshFact(pick(r.value, m.freshness.path), now, m.freshness.max_age_min)) return null;
  if (r.ageMin !== undefined && !m.path && !m.count && !m.pending) return r.ageMin;
  if (m.pending) {
    const rows = r.rows ?? [];
    const field = m.pending.field ?? 'event';
    for (let i = rows.length - 1; i >= 0; i--) {
      const ev = rows[i]![field];
      if (m.pending.cleared_by.includes(String(ev))) return 0;
      if (ev === m.pending.event) return ageMinOf(rows[i]!, 'at', now) ?? null;
    }
    return 0;
  }
  if (m.count) {
    const c = m.count;
    const base = c.at ? pick(r.value, c.at) : r.rows ?? r.value;
    const rows = Array.isArray(base) ? base.filter(isObj) : isObj(base) ? Object.values(base).filter(isObj) : null;
    if (!rows) return null;
    return rows.filter(row =>
      Object.entries(c.where ?? {}).every(([k, v]) => row[k] === v)
      && (c.empty ?? []).every(k => { const v = row[k]; return v === undefined || v === null || (Array.isArray(v) && v.length === 0); })
      && (!c.older_than_min || (ageMinOf(row, c.older_than_min.field, now) ?? -1) >= c.older_than_min.min)
      && (!c.window_min || ((a => a !== null && a >= 0 && a <= c.window_min!.min)(ageMinOf(row, c.window_min.field, now))))).length;
  }
  if (m.path && m.equals !== undefined) {
    const v = pick(r.value, m.path);
    return v === undefined || v === null ? null : v === m.equals ? 1 : 0;
  }
  return m.path ? asNumber(pick(r.value, m.path)) : null;
}

/** Resolve every `want` bound once (load time) · lookup null = unresolved → that condition reads unmeasured. Pure: returns a copy. */
export function resolveWants(p: CouncilPolicy, lookup: (ref: string) => WantBound | null): CouncilPolicy {
  const fix = (c: Condition): Condition => c.red.want === undefined ? c : { ...c, red: { ...c.red, wantResolved: lookup(c.red.want) } };
  return { ...p, signals: p.signals.map(s => ({ ...s, all: s.all.map(fix), ...(s.binding_when ? { binding_when: s.binding_when.map(fix) } : {}) })) };
}

function wantNumber(v: number | string, reading: Reading | undefined): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = /^\$targets\.([a-z][a-z0-9_]*)$/u.exec(v);
  return m && reading?.ok ? asNumber(pick(reading.value, `targets.${m[1]}`)) : null;
}

/** Depth into red of one reading (≥ 0 red · < 0 green) · null = unmeasured. */
function depthOf(value: number | null, red: Bound, readings: Readings, source: string): number | null {
  if (value === null) return null;
  if (red.at_least !== undefined) return value - red.at_least;
  if (red.at_most !== undefined) return red.at_most - value;
  if (red.want !== undefined) {
    const w = red.wantResolved;
    if (!w) return null;
    const bound = wantNumber('at_least' in w ? w.at_least : w.at_most, readings[source]);
    if (bound === null) return null;
    return 'at_least' in w ? bound - value - Number.EPSILON : value - bound - Number.EPSILON;
  }
  const r = readings[source];
  const bound = r?.ok && red.below_path ? asNumber(pick(r.value, red.below_path)) : null;
  return bound === null ? null : bound - value - Number.EPSILON;
}

export function assessBinding(conditions: readonly Condition[] | undefined, readings: Readings, now: number) {
  if (!conditions?.length) return undefined;
  const evidence: string[] = [];
  let unmeasured = false;
  for (const { measure: spec, red } of conditions) {
    const value = measure(spec, readings, now);
    const depth = depthOf(value, red, readings, spec.source);
    if (depth === null) unmeasured = true;
    else if (depth >= 0) evidence.push(`${spec.path?.replace(/^metrics\./, '') ?? spec.source}=${value}`);
  }
  return { evidence, unmeasured: !evidence.length && unmeasured };
}

/** Use the largest stock reading for overlapping queues. A rate decline adds weight only to measured blockage. */
export function assessLandingImpact(spec: LandingImpact | undefined, readings: Readings, now: number) {
  if (!spec) return undefined;
  if (spec.exclude_when?.length && spec.exclude_when.every(({ measure: m, red }) => {
    const depth = depthOf(measure(m, readings, now), red, readings, m.source);
    return depth !== null && depth >= 0;
  })) return { excluded: spec.exclude_reason, score: 0, evidence: spec.exclude_reason };
  const stocks = spec.blocked.map(m => measure(m, readings, now)).filter((n): n is number => n !== null);
  if (!stocks.length) return { score: null };
  const blocked = Math.max(0, ...stocks);
  const current = spec.decline ? measure(spec.decline.current, readings, now) : null;
  const baseline = spec.decline ? measure(spec.decline.baseline, readings, now) : null;
  const decline = current !== null && baseline !== null ? Math.max(0, baseline - current) : null;
  return { decline, score: blocked > 0 ? blocked * spec.weight + (decline ?? 0) * (spec.decline?.weight ?? 0) : 0,
    evidence: blocked > 0 ? `landing impact: blocked=${blocked}${decline === null ? '' : `, recent rate drop=${decline}/h`}` : undefined };
}

/** Shared prescription rules. Keep the stalled stage eligible when every binding red is stalled. */
export function selectBindingReds<T extends { stage: string }>(
  measured: readonly { candidate: T; metric: string; binding?: string[]; bindingUnmeasured?: boolean; direct?: boolean; misses?: number; landingImpact?: ReturnType<typeof assessLandingImpact> }[],
  order: readonly string[], noImprovementAfter = Infinity, impactOverDirectRatio = Infinity,
) {
  const skipped: string[] = [];
  const nonBinding: { candidate: T; reason: string }[] = [];
  const binding = measured.filter(row => {
    if (row.landingImpact?.excluded) {
      nonBinding.push({ candidate: row.candidate, reason: row.landingImpact.excluded });
      skipped.push(row.landingImpact.excluded);
      return false;
    }
    if (row.bindingUnmeasured || row.binding?.length !== 0) return true;
    skipped.push(`${row.metric} is not binding`);
    return false;
  });
  const exhausted = binding.filter(row => (row.misses ?? 0) >= noImprovementAfter);
  const stages = new Set(exhausted.map(row => row.candidate.stage));
  const alternatives = binding.filter(row => !stages.has(row.candidate.stage));
  const eligible = alternatives.length ? alternatives : binding;
  if (alternatives.length) {
    for (const row of exhausted) skipped.push(`${row.metric} did not improve in ${row.misses} follow-ups`);
  }
  const rank = (a: typeof eligible[number], b: typeof eligible[number]) =>
    (b.landingImpact?.score ?? 0) - (a.landingImpact?.score ?? 0)
      || order.indexOf(a.candidate.stage) - order.indexOf(b.candidate.stage);
  const ranked = [...eligible].sort(rank);
  const direct = ranked.find(row => row.direct);
  const directScore = direct?.landingImpact?.score ?? null;
  const top = ranked[0];
  const topScore = top?.landingImpact?.score ?? null;
  const impactOverride = top && !top.direct && directScore !== null && directScore > 0 && topScore !== null
    && topScore > directScore * impactOverDirectRatio ? top.candidate : undefined;
  const scored = ranked.filter(row => (row.landingImpact?.score ?? 0) > 0);
  // A single stock with no corroborating rate decline cannot displace the ordinary stage order.
  const comparable = new Set(scored.map(row => row.candidate.stage)).size > 1
    || scored.some(row => (row.landingImpact?.decline ?? 0) > 0);
  const impactRanked = eligible.length > 1 && comparable ? scored.map(row => row.candidate) : [];
  return { red: eligible.map(row => row.candidate), direct: direct?.candidate, impactOverride, impactRanked, skipped, nonBinding };
}

export function evalSignal(s: Signal, readings: Readings, now: number): SignalVerdict {
  const values: (number | null)[] = [];
  const depths: (number | null)[] = [];
  for (const c of s.all) {
    const v = measure(c.measure, readings, now);
    values.push(v);
    depths.push(depthOf(v, c.red, readings, c.measure.source));
  }
  const red = depths.some(d => d === null) ? null : !depths.some(d => d !== null && d < 0);
  const binding = assessBinding(s.binding_when, readings, now);
  const state = readings.doctor_state;
  const followUps = state?.ok ? pick(state.value, 'followUps') : undefined;
  const followUp = isObj(followUps) ? followUps[s.id] : undefined;
  const episodes = state?.ok ? pick(state.value, 'episodes') : undefined;
  const misses = isObj(followUp) && Array.isArray(episodes)
    && episodes.some(row => isObj(row) && row.id === followUp.episode && row.metric === s.id && row.state !== 'verified')
    ? asNumber(followUp.misses) : null;
  return { id: s.id, stage: s.stage, domain: s.domain, red, values, depth: depths[0] ?? null,
    landingImpact: assessLandingImpact(s.landing_impact, readings, now),
    ...(binding ? { binding: binding.evidence, bindingUnmeasured: binding.unmeasured } : {}), ...(misses === null ? {} : { misses }) };
}

/** The table: every declared stage in order · owner = the rnr A of its first signal's domain. */
export function foldTable(p: CouncilPolicy, verdicts: readonly SignalVerdict[], owners: Readonly<Record<string, string>>): StageRow[] {
  const order = p.stages.map(stage => stage.id);
  const signals = new Map(p.signals.map(signal => [signal.id, signal]));
  const { red: eligible, direct, impactOverride, impactRanked } = selectBindingReds(verdicts.filter(v => v.red === true).map(candidate => ({
    candidate, metric: candidate.id, binding: candidate.binding, bindingUnmeasured: candidate.bindingUnmeasured, misses: candidate.misses,
    direct: signals.get(candidate.id)?.throughput_direct, landingImpact: candidate.landingImpact,
  })), order, p.selection?.no_improvement_after, p.selection?.impact_over_direct_ratio);
  // The meter has already compared check failures to actual waits, including review.
  const priority = eligible.find(v => v.id === 'gate_checks_front') ?? impactOverride ?? direct ?? impactRanked[0];
  const selectedStage = priority?.stage ?? order.find(stage => eligible.some(v => v.stage === stage));
  const stageReds = eligible.filter(v => v.stage === selectedStage);
  const bound = stageReds.find(v => v.binding?.length);
  const selected = priority ? [priority] : bound ? [bound] : stageReds;
  return p.stages.map(st => {
    const vs = verdicts.filter(v => v.stage === st.id);
    const red = vs.filter(v => v.red === true).map(v => v.id);
    const unmeasured = vs.filter(v => v.red === null).map(v => v.id);
    const domain = (red.length ? vs.find(v => v.red === true) : vs[0])?.domain;
    return { id: st.id, label: st.label, owner: domain ? owners[domain] ?? null : null, red, unmeasured,
      prescription: st.id === selectedStage && selected[0]
        ? { red: selected.map(v => v.id), owner: owners[selected[0].domain] ?? null } : null,
      state: !vs.length ? 'none' : red.length ? 'red' : unmeasured.length ? 'unmeasured' : 'green' };
  });
}

/** The whole table as one text. A decision node hands a model only words and numbers of a node's output, never its lists, so without this
 *  line the chair was asked to choose between two signals it could not see. An unmeasured number is written «unknown», never 0. */
export function boardText(stages: readonly { id: string; value: number | null; target: number | null; queue: number | null; red: boolean | null; why?: string }[],
  verdicts: readonly SignalVerdict[], front: StageRow | null): string {
  const n = (v: number | null | undefined) => v == null ? 'unknown' : String(v);
  const rows = stages.map(s => `${s.id}: ${n(s.value)}/h of ${n(s.target)} wanted, ${n(s.queue)} waiting, ${s.red === null ? 'state unknown' : s.red ? 'RED' : 'ok'}${s.red && s.why ? ` (${s.why})` : ''}`);
  const signals = verdicts.filter(v => v.red !== false).map(v => `${v.id} [${v.stage}]: ${v.red ? 'RED' : 'unknown'}, values ${v.values.map(n).join('/')}, depth ${n(v.depth)}`);
  return ['STAGES', ...rows, 'SIGNALS', ...signals, ...(front ? [`CHOICES front = ${front.red[0] ?? 'none'}, alternate = ${front.red[1] ?? 'none'}`] : [])].join('\n');
}

/** The stage selected for prescription, with its eligible causes and default owner. */
export function frontRed(table: readonly StageRow[]): StageRow | null {
  const selected = table.find(row => row.prescription);
  return selected?.prescription ? { ...selected, ...selected.prescription } : null;
}

export interface CouncilRx {
  id: string; stage: string; signal: string; domain: string; owner: string; action: string;
  step: number; holder: string; holds: number; opened: string; due: string; depth0: number | null; depthLast: number | null;
  status: 'open' | 'verified' | 'escalated'; autopsied?: boolean; history: { at: string; event: string; to?: string; depth?: number | null }[];
}
export interface CouncilState { rx: CouncilRx[]; notices: Record<string, string> }

export interface LadderAction { kind: 'mail' | 'nudge' | 'op-card' | 'joint-p0'; to: string; rx: string; body: string; key: string }

/** Re-measure every open Rx that is due: green → verified · closed its gap by improve_ratio (and holds left) → hold ·
 *  still red or unmeasured ×2 → climb owner → COS (nudge owner ⊕ deputy) → OP card → DIRECTOR (joint ledger P0). */
export function reviewRx(state: CouncilState, p: CouncilPolicy, verdicts: readonly SignalVerdict[], now: number,
  deputies?: Readonly<Record<string, string>>, resolve?: ActingBodyResolve): { state: CouncilState; actions: LadderAction[]; autopsy: string[] } {
  const actions: LadderAction[] = [];
  const autopsy: string[] = [];
  const at = new Date(now).toISOString();
  const unmeasuredThreshold = p.meeting.unmeasured_escalate_after ?? 2;
  const rx = state.rx.map(r => {
    if ((r.status !== 'open' && r.status !== 'escalated') || Date.parse(r.due) > now) return r;
    const v = verdicts.find(x => x.id === r.signal);
    const next: CouncilRx = { ...r, history: [...r.history], depthLast: v?.depth ?? r.depthLast };
    const red = v?.binding?.length === 0 && v.red !== false ? (v.bindingUnmeasured ? null : false) : v?.red;
    if (red === false) {
      next.status = 'verified';
      next.history.push({ at, event: 'verified', depth: v?.depth });
      return next;
    }
    if (r.status === 'escalated') {
      next.due = new Date(now + p.meeting.due_min * MINUTE).toISOString();
      return next;
    }
    if (red == null || !v) {
      let streak = 1;
      for (let i = r.history.length - 1; i >= 0 && r.history[i]!.event === 'unmeasured'; i--) streak++;
      next.history.push({ at, event: 'unmeasured' });
      next.due = new Date(now + p.meeting.due_min * MINUTE).toISOString();
      if (streak < unmeasuredThreshold) return next;
    } else {
      const base = r.depthLast ?? r.depth0;
      const improved = base !== null && v.depth !== null && base > 0 && (base - v.depth) / base >= p.meeting.improve_ratio;
      next.due = new Date(now + p.meeting.due_min * MINUTE).toISOString();
      if (improved && r.holds < p.meeting.hold_when_improving) {
        next.holds = r.holds + 1;
        next.history.push({ at, event: 'hold', depth: v.depth });
        return next;
      }
    }
    // A deadline must not hand work to an idle council seat. Re-resolve the
    // accountable owner before climbing: the resolver excludes the council
    // ladder seats, and a proxy result falls through to the existing OP card.
    const body = resolve?.(r.owner);
    if (body && !body.proxy && body.body && body.body !== r.holder && !p.ladder.slice(1).includes(body.body)) {
      next.holder = body.body; next.holds = 0;
      next.history.push({ at, event: 'handoff', to: body.body, depth: v?.depth ?? null });
      actions.push({ kind: 'mail', to: body.body, rx: r.id,
        body: `[COS pipeline council · handoff] ${r.signal}: ${r.action}\nDue: ${next.due}\n${body.why ?? ''}`,
        key: `council:handoff:${r.id}:${body.body}` });
      return next;
    }
    const base = r.depthLast ?? r.depth0;
    // If body resolution is available, COS is a coordinator rather than an
    // executable handoff. A spent or unavailable body proceeds to the OP card.
    let step = Math.min(r.step + 1, p.ladder.length - 1);
    if (resolve && p.ladder[step] === 'COS' && step < p.ladder.length - 1) step++;
    const holder = p.ladder[step] === 'owner' ? r.owner : p.ladder[step]!;
    if (step !== r.step) {
      next.step = step; next.holder = holder; next.holds = 0;
      next.history.push({ at, event: 'step', to: holder, depth: v?.depth ?? null });
      const body = `[COS 파이프라인 회의 · 상향 ${step}/${p.ladder.length - 1}] ${r.stage} 단계 ${r.signal} 가 처방 뒤에도 줄지 않았다 (깊이 ${base ?? '?'} → ${v?.depth ?? '?'})\n주인 ${r.owner} · 처방 ${r.action}\n기한 ${next.due} · 검증 ${r.signal} 빨강 해소`;
      if (holder === 'COS') {
        actions.push({ kind: 'mail', to: 'COS', rx: r.id, body, key: `council:step:${r.id}:${step}` });
        actions.push({ kind: 'nudge', to: r.owner, rx: r.id, body: `[COS 재촉] ${r.stage} 단계 ${r.signal} 기한 경과 — 주인 ${r.owner} 이행 요청\n처방 ${r.action}\n기한 ${next.due}`, key: `council:nudge:${r.id}:owner` });
        const deputy = deputies?.[r.owner];
        if (deputy && deputy !== r.owner && deputy !== 'COS') {
          actions.push({ kind: 'nudge', to: deputy, rx: r.id, body: `[COS 대행 재촉] ${r.stage} 단계 ${r.signal} 기한 경과 — ${r.owner} 대행 ${deputy}\n처방 ${r.action}\n기한 ${next.due}`, key: `council:nudge:${r.id}:deputy` });
        }
      } else if (holder === 'OP') {
        actions.push({ kind: 'op-card', to: 'OP', rx: r.id, body, key: `council:step:${r.id}:${step}` });
      } else if (holder === 'DIRECTOR') {
        next.status = 'escalated';
        actions.push({ kind: 'joint-p0', to: 'DIRECTOR', rx: r.id, body, key: `council:step:${r.id}:${step}` });
      } else {
        actions.push({ kind: 'mail', to: holder, rx: r.id, body, key: `council:step:${r.id}:${step}` });
      }
    } else {
      if (holder === 'DIRECTOR') next.status = 'escalated';
      next.history.push({ at, event: 'stay', to: holder, depth: v?.depth ?? null });
    }
    if (next.step >= p.meeting.autopsy_after_steps && !r.autopsied) { next.autopsied = true; autopsy.push(r.id); }
    return next;
  });
  return { state: { ...state, rx }, actions, autopsy };
}

/** Open one Rx for the chosen red signal of the front-most red stage — unless one is open for that stage (the council's own, or
 *  the doctor's episode on the mapped stage: fold, no second prescription). */
export function prescribe(state: CouncilState, p: CouncilPolicy, stage: StageRow, signalId: string, verdicts: readonly SignalVerdict[],
  doctorOpenStages: readonly string[], now: number): { state: CouncilState; opened: CouncilRx | null; folded: string | null } {
  const sig = p.signals.find(s => s.id === signalId);
  const own = sig?.own_rx
    ? state.rx.find(r => (r.status === 'open' || r.status === 'escalated') && r.signal === signalId)
    : state.rx.find(r => (r.status === 'open' || r.status === 'escalated') && r.stage === stage.id);
  if (own) return { state, opened: null, folded: `council:${own.id}` };
  const doctorStage = sig?.own_rx ? undefined : doctorOpenStages.map(s => p.doctor_stage_map[s] ?? s).find(s => s === stage.id);
  if (doctorStage) return { state, opened: null, folded: `doctor:${doctorStage}` };
  const v = verdicts.find(x => x.id === signalId);
  if (!sig || !stage.owner) return { state, opened: null, folded: null };
  const at = new Date(now).toISOString();
  const rx: CouncilRx = { id: `${sig.id}@${at}`, stage: stage.id, signal: sig.id, domain: sig.domain, owner: stage.owner, action: sig.action,
    step: 0, holder: stage.owner, holds: 0, opened: at, due: new Date(now + p.meeting.due_min * MINUTE).toISOString(),
    depth0: v?.depth ?? null, depthLast: v?.depth ?? null, status: 'open', history: [{ at, event: 'open', to: stage.owner, depth: v?.depth ?? null }] };
  return { state: { ...state, rx: [...state.rx, rx] }, opened: rx, folded: null };
}

/** One earlier meeting, as the minutes row stored it (COUNCIL-MUST-DECIDE reads `red` · the line is the fallback). */
export interface PriorMeeting { readonly red?: string; readonly line?: string }

/** What the chair must put on the minutes when the same front red has repeated (COUNCIL-MUST-DECIDE). */
export interface ChairDecision {
  /** decided = owner · action · due · blocked = the reason no owner could be named, plus who gets the OP card */
  readonly kind: 'decided' | 'blocked';
  readonly line: string;
  readonly owner: string;
  readonly action: string;
  readonly due: string;
  readonly stage: string;
  readonly signal: string;
  /** meetings in a row that carried this same red line, this one included */
  readonly streak: number;
  /** blocked only: who receives the one card */
  readonly cardTo?: string;
}

/** The red identity of one meeting: the front stage and its red signals in declared order. Empty = no front red. */
export function redLineOf(table: readonly StageRow[]): string {
  const front = frontRed(table);
  return front ? `${front.id}:${front.red.join('+')}` : '';
}

/**
 * COUNCIL-MUST-DECIDE (0.4.21 P0 · 대표 12-19 06:0x «카운슬은 하나 · 주최자가 똑똑해서 정리되어야»).
 * The same front red on `same_red_decide` meetings in a row (this one included) is one chair line — the owner, the
 * action, and the due — or, when no owner can be named, one «cannot decide» reason and who gets the OP card. A
 * different red, a green table, or a shorter streak decides nothing. Pure: the caller holds the earlier lines.
 */
/** COUNCIL-DECIDE-ACTING-BODY (from #48111 · 대표 12-19 «주인 무응답이면 다음 행동 몸»): the chair names an owner that ACTS. `resolve`
 *  = the canonical owner-body walk (kit/owner-body resolveOwnerBody · deputy ⊕ up) · proxy = nobody on the chain acts. */
export type ActingBodyResolve = (owner: string) => { body: string; proxy: boolean; why: string | null };

export function chairDecision(p: CouncilPolicy, table: readonly StageRow[], prior: readonly PriorMeeting[], now: number, resolve?: ActingBodyResolve): ChairDecision | null {
  const front = frontRed(table);
  const line = redLineOf(table);
  if (!front || !line) return null;
  const need = p.meeting.same_red_decide;
  let streak = 1;
  for (let i = prior.length - 1; i >= 0 && streak < need; i--) {
    const earlier = prior[i]!.red ?? '';
    if (earlier !== line) break;
    streak++;
  }
  if (streak < need) return null;
  const sig = p.signals.find(s => s.id === front.red[0]);
  const due = new Date(now + p.meeting.due_min * MINUTE).toISOString();
  if (!front.owner || !sig) {
    const why = !front.owner ? `no owner for stage ${front.id}` : `no action declared for ${front.red[0]}`;
    return { kind: 'blocked', stage: front.id, signal: front.red[0] ?? '', owner: '', action: '', due: '', streak,
      cardTo: p.meeting.undecided_to,
      line: `cannot decide: ${why} (${line} x${streak}) — card ${p.meeting.undecided_to}` };
  }
  // COUNCIL-DECIDE-ACTING-BODY: an owner without an acting body (12-18 night: eight meetings with the Rx sitting on a seat that never
  // acts) hands the decision to the next acting body on its deputy ⊕ up chain · nobody acts = «cannot decide» ⊕ the card.
  const body = resolve?.(front.owner);
  if (body?.proxy) {
    const why = `no acting body for ${front.owner}${body.why ? ` (${body.why})` : ''}`;
    return { kind: 'blocked', stage: front.id, signal: sig.id, owner: '', action: '', due: '', streak, cardTo: p.meeting.undecided_to,
      line: `cannot decide: ${why} (${line} x${streak}) — card ${p.meeting.undecided_to}` };
  }
  const owner = body?.body ?? front.owner;
  const handed = owner !== front.owner ? ` (${front.owner} → ${owner}${body?.why ? `: ${body.why}` : ''})` : '';
  return { kind: 'decided', stage: front.id, signal: sig.id, owner, action: sig.action, due, streak,
    line: `${p.meeting.chair}: ${owner}${handed} | ${sig.action} | due ${due}` };
}

/** The minutes line (one per meeting) — the table in stage order, then the chair line when one was forced. */
export function minutesLine(table: readonly StageRow[], decision?: ChairDecision | null): string {

  const mark = { red: '🔴', green: '🟢', unmeasured: '⚪', none: '·' } as const;
  const tableLine = table.map(r => `${mark[r.state]}${r.label}${r.red.length ? `(${r.red.join(',')}→${r.owner ?? '?'})` : ''}${r.unmeasured.length ? `(unmeasured: ${r.unmeasured.join(',')})` : ''}`).join(' → ');
  return decision ? `${tableLine} | ${decision.line}` : tableLine;
}
