import type { Bottleneck, RiskPolicy, Snapshot } from '../risk-phase/index.js';
import { distOf, numField } from '../risk-phase/index.js';
import type { ThroughputTargets } from '../stage-slots/live.js';

export const MINUTE = 60_000;
export interface Check {
  stage: string;
  max?: number;
  target?: keyof ThroughputTargets;
  liaison?: string;
  risk?: string;
  action: string;
  /** BOTTLENECK-DOCTOR-TRAIN-STALL-INPUT: the cause key when no risk row names it (default = the metric) */
  cause?: string;
  /** red → this check is the sole candidate unless a `land_stage.preempt_after` stage is red too (a stalled train outranks every
   *  upstream stage — 12-10 the doctor said «supply» five ticks while the train landed 0 for 2 h with 42~54 cars queued) */
  preempt?: boolean;
  /** msg ledger priority of the prescription mail (1 = ledger p0 · throughput-targets drop.mail_priority) · absent = none */
  mail_priority?: number;
}
/** BOTTLENECK-DOCTOR-TRAIN-STALL-INPUT: the land stage read beside the upstream (cos-capacity.yaml doctor.land_stage). */
export interface LandStagePolicy {
  stage: string;
  window_min: number;
  upstream_metric: string;
  upstream_target: keyof ThroughputTargets;
  upstream_supplied_ratio: number;
  skip_when_supplied: string[];
  preempt_after: string[];
}
export interface DoctorPolicy {
  order: string[];
  stage_aliases: Record<string, string>;
  due_min: number;
  ongoing_min: number;
  remeasure_min: number;
  max_fact_age_min: number;
  missed_after_min: number;
  owner_window_min: number;
  failures_before_card: number;
  storm_stop_after: number;
  brain_attempts: number;
  brain_grades: string[];
  brain_timeout_ms: number;
  /** BD-BRAIN-BUDGET (OP 12-10 12:3x): the whole brain step (every grade · every attempt) ends inside this budget — below the node
   *  recipe timeout — so a hung provider falls back to the ranked first candidate instead of failing the run. Absent = no cap. */
  brain_budget_ms?: number;
  checks: Record<string, Check>;
  review: { waiting_max: number; tick_gap_min: number; backoff_sec: number };
  /** BOTTLENECK-DOCTOR-FRONT-RED-ORDER: the landing audit class (op-landing-audit.yaml) whose PRs are `review_held_prs` · absent = unread */
  review_hold?: { audit_class: string };
  /** prescription receivers' liveness (tick file under <state>/loop-agents/) · absent = every receiver counts as alive */
  receivers?: Record<string, { tick: string; fresh_min: number }>;
  stand_in?: string;
  main_red_window_min?: number;
  train_tail_bytes?: number;
  unobserved_owner?: string;
  land_stage?: LandStagePolicy;
  /** BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR: a tick whose `required` metrics are null is «unmeasured», never «clear» ·
   *  a probe slower than `slow_probe_ms` is named in the report */
  measure?: { required: string[]; slow_probe_ms: number };
}

/** The required metrics the tick could not read (null) — non-empty = the tick cannot call the pipeline clear. */
export function missingRequired(facts: Facts, policy: DoctorPolicy): string[] {
  return (policy.measure?.required ?? []).filter(metric => facts.metrics[metric] == null);
}

/** Probes that failed or ran past `slow_probe_ms` — the «why» of a slow or incomplete tick, by source name. */
export function probeTrouble(facts: Facts, policy: DoctorPolicy): { failed: string[]; slow: string[] } {
  const rows = Object.entries(facts.probes ?? {});
  const limit = policy.measure?.slow_probe_ms ?? Infinity;
  return { failed: rows.filter(([, p]) => !p.ok).map(([name]) => name), slow: rows.filter(([, p]) => p.ms > limit).map(([name]) => name) };
}
/** one observation source read: elapsed ms · ok · the error when it threw (BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR ②) */
export interface Probe { ms: number; ok: boolean; error?: string }
export interface Facts {
  at: number;
  probes?: Record<string, Probe>;
  metrics: Record<string, number | null>;
  risk: Snapshot;
  overloadedHosts: string[];
  throughputAt: string | null;
}
export interface Candidate {
  stage: string;
  owner: string | null;
  action: string;
  cause_key: string;
  metric: string;
  bound: number;
  below: boolean;
  score: number;
  mail_priority?: number;
}
export interface Draft extends Candidate {
  owner: string;
  due_at: string;
  verify: string;
}

function share(row: Bottleneck, snapshot: Snapshot): number {
  if (row.dist && row.key !== null) {
    const counts = distOf(snapshot, row.dist) ?? {};
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    return total > 0 ? (counts[row.key] ?? 0) / total : 0;
  }
  if (!row.field || !row.of) return 0;
  const count = numField(snapshot, row.field);
  const total = numField(snapshot, row.of);
  return count !== null && total !== null && total > 0 ? Math.min(1, count / total) : 0;
}

/** The upstream delivered to the land door (GREEN intake/h ≥ ratio × target) — then a red land stage is the binding one. */
export function upstreamSupplied(facts: Facts, policy: DoctorPolicy, targets: ThroughputTargets): boolean {
  const land = policy.land_stage;
  const value = land ? facts.metrics[land.upstream_metric] : null;
  return Boolean(land) && value != null && Number.isFinite(value) && value >= land!.upstream_supplied_ratio * targets[land!.upstream_target];
}

export function decide(facts: Facts, policy: DoctorPolicy, risk: RiskPolicy, targets: ThroughputTargets, owners: Readonly<Record<string, string>>) {
  const red = Object.entries(policy.checks).flatMap(([metric, check]) => {
    const value = facts.metrics[metric];
    const bound = check.target ? targets[check.target] : check.max;
    if (value == null || bound === undefined || !Number.isFinite(value)) return [];
    if (check.target ? value >= bound : value <= bound) return [];
    const row = risk.bottlenecks.find(row => row.id === check.risk);
    return [{ stage: check.stage, metric, bound, below: Boolean(check.target),
      owner: row?.owner ?? (check.liaison ? owners[check.liaison] : undefined) ?? null,
      action: row?.knob ?? check.action, cause_key: row?.id ?? check.cause ?? metric, score: row ? share(row, facts.risk) : 0,
      ...(check.mail_priority === undefined ? {} : { mail_priority: check.mail_priority }) }];
  });
  const land = policy.land_stage;
  const preempt = red.find(check => policy.checks[check.metric]?.preempt);
  if (preempt && !red.some(check => (land?.preempt_after ?? []).includes(check.stage))) return { candidates: [preempt], ignite: !preempt.owner };
  // upstream supplied ⊕ land red → the upstream stages are not the bottleneck (their own reds stay visible in the metrics)
  const skip = new Set(land && upstreamSupplied(facts, policy, targets) && red.some(check => check.stage === land.stage) ? land.skip_when_supplied : []);
  const stage = policy.order.find(stage => !skip.has(stage) && red.some(check => check.stage === stage));
  const fallback = red.find(check => check.stage === stage);
  if (!fallback) return { candidates: [], ignite: false };
  // BOTTLENECK-DOCTOR-FRONT-RED-ORDER: a red check that names its own cause with no risk row of that id (review-hold) is a direct
  // measurement of the cause — it outranks a cause inferred from a refusal share in the same stage (land-pregate-red on review)
  const named = red.filter(check => check.stage === stage && policy.checks[check.metric]?.cause && !risk.bottlenecks.some(row => row.id === check.cause_key));
  if (named.length) return { candidates: named, ignite: named.length > 1 || !named[0]!.owner };
  const ranked = risk.bottlenecks.flatMap(row => {
    if ((policy.stage_aliases[row.stage] ?? row.stage) !== stage) return [];
    const score = share(row, facts.risk);
    if (score <= 0) return [];
    // a check that names its own cause (train-stall · review-hold) is matched only by the risk row of that id — an unrelated row of the
    // same stage (land-pregate-red on review) must not re-route a measured review hold to its owner
    const match = red.find(check => check.stage === stage && check.cause_key === row.id)
      ?? red.find(check => check.stage === stage && !policy.checks[check.metric]?.cause
        && (!check.below || check.metric === (row.serves === 'lands' ? 'lands_per_hour' : 'greens_per_hour')));
    if (!match) return [];
    return [{ ...match, owner: row.owner, action: row.knob, cause_key: row.id, score }];
  }).sort((a, b) => b.score - a.score || a.cause_key.localeCompare(b.cause_key));
  const candidates = ranked.length ? ranked.filter(row => row.score === ranked[0]!.score) : red.filter(check => check.stage === stage);
  return { candidates, ignite: candidates.length > 1 || (!ranked.length && fallback.below) || !fallback.owner };
}

export function draft(candidate: Candidate | undefined, now: number, policy: DoctorPolicy): Draft | null {
  if (!candidate?.owner || candidate.owner === 'OP') return null;
  const operator = candidate.below ? '>=' : candidate.bound === 0 ? '==' : '<=';
  return { ...candidate, owner: candidate.owner, due_at: new Date(now + policy.due_min * MINUTE).toISOString(),
    verify: `${candidate.metric}${operator}${candidate.bound}` };
}

export function recovered(row: Candidate, facts: Facts): boolean {
  const value = facts.metrics[row.metric];
  return value != null && Number.isFinite(value) && (row.below ? value >= row.bound : value <= row.bound);
}

export type BrainVerdict = 'ok' | 'brain-failed';

/** BD-BRAIN-BUDGET: the brain asks its grades in order inside one total budget. Each ask races the remaining budget (a provider that
 *  ignores its abort signal cannot hold the node past the recipe timeout). No supported answer → the ranked first candidate, and the
 *  verdict says so (`brain-failed`) — the tick still prescribes deterministically and the observation is honest about it. */
export async function chooseWithin(candidates: readonly Candidate[], policy: DoctorPolicy, ask: (grade: string, options: readonly Candidate[]) => Promise<string | null>,
  now: () => number = Date.now): Promise<{ candidate: Candidate | undefined; brain: BrainVerdict; asks: number }> {
  const deadline = policy.brain_budget_ms ? now() + policy.brain_budget_ms : null;
  let asks = 0;
  for (const [index, grade] of policy.brain_grades.entries()) {
    for (let attempt = 0; attempt < (index === 0 ? policy.brain_attempts : 1); attempt++) {
      const remaining = deadline === null ? null : deadline - now();
      if (remaining !== null && remaining <= 0) return { candidate: candidates[0], brain: 'brain-failed', asks };
      asks++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const capped = remaining === null ? ask(grade, candidates)
        : Promise.race([ask(grade, candidates), new Promise<null>(done => { timer = setTimeout(() => done(null), remaining); })]);
      const key = await capped.catch(() => null).finally(() => clearTimeout(timer));
      const selected = candidates.find(row => row.cause_key === key);
      if (selected) return { candidate: selected, brain: 'ok', asks };
    }
  }
  return { candidate: candidates[0], brain: 'brain-failed', asks };
}

export async function choose(candidates: readonly Candidate[], policy: DoctorPolicy, ask: (grade: string, options: readonly Candidate[]) => Promise<string | null>) {
  return (await chooseWithin(candidates, policy, ask)).candidate;
}
