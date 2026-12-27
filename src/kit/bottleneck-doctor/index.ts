import type { Bottleneck, RiskPolicy, Snapshot } from '../risk-phase/index.js';
import { distOf, numField } from '../risk-phase/index.js';
import { assessBinding, assessLandingImpact, evalSignal, selectBindingReds, type Readings, type SelectionSignal, type Signal } from '../pipeline-council/index.js';
import type { ThroughputTargets } from '../stage-slots/live.js';
import type { StageTable } from '../stage-capacity/index.js';

export const MINUTE = 60_000;
const ORGAN_STALL_PREFIX = 'organ_stalled:';
export const organStallMetric = (organ: string) => `${ORGAN_STALL_PREFIX}${organ}`;
const STAGE_THROUGHPUT_PREFIX = 'stage_throughput:';
/** PIPELINE-STAGE-CAPACITY-OWNER: the throughput reading of one stage of the capacity table (kit/stage-capacity) */
export const stageThroughputMetric = (stage: string) => `${STAGE_THROUGHPUT_PREFIX}${stage}`;
export interface Check {
  stage: string;
  signal?: Signal;
  max?: number;
  at_least?: number;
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
  refusal_at_least?: Record<string, number>;
  order: string[];
  stage_aliases: Record<string, string>;
  due_min: number;
  ongoing_min: number;
  remeasure_min: number;
  max_fact_age_min: number;
  missed_after_min: number;
  owner_window_min: number;
  failures_before_card: number;
  escalation?: {
    escalate_after_min: number;
    /** Accountable owner at exhaustion. Mail follows the action door. */
    exhausted_request_owner: string;
    no_door_owner: string;
    /** The owner's recorded action rows (`<state>/<ledger>`) — one row for the cause closes the exhausted case. */
    action_ledger: string;
    /** ORG-SUPPLY-UNDER-TC (지시 12-18 13:3x «단계 주인 → TC(지렛대 발사) → OP 는 crown·예산·조직 사안만»): a rung whose owner is this
     *  address fires a TC lever first — one TC Rx row (stage-jam family) to the stage's sub-coordinator (tc_levers) — before its mail. */
    tc_owner?: string;
    /** stage → the sub-coordinator ⊕ the rx-levers.yaml cause its lever answers (graphs/policies/rx-levers.yaml) · absent = structural alert */
    tc_levers?: Record<string, { actor: string; cause: string; causes?: Record<string, { actor: string; cause: string }> }>;
    /** cause_key → crown | budget | org — only these causes' exhausted ladder also asks OP (every other one stops at TC) */
    op_causes?: Record<string, string>;
    default: { rungs: readonly { action: string; owner?: string }[] };
    causes: Record<string, { rungs: readonly { action: string; owner?: string }[] }>;
  };
  /** liaison-map primary_kpi → its actor (address · sla_min). A metric absent here has no KPI owner. */
  kpi_owners?: Record<string, { address: string; sla_min: number }>;
  storm_stop_after: number;
  brain_attempts: number;
  brain_grades: string[];
  brain_timeout_ms: number;
  /** BD-BRAIN-BUDGET (OP 12-10 12:3x): the whole brain step (every grade · every attempt) ends inside this budget — below the node
   *  recipe timeout — so a hung provider falls back to the ranked first candidate instead of failing the run. Absent = no cap. */
  brain_budget_ms?: number;
  checks: Record<string, Check>;
  review: { waiting_max: number; tick_gap_min: number; backoff_sec: number };
  selection?: {
    no_improvement_after: number;
    impact_over_direct_ratio?: number;
    review_train_waiting_min: number;
    claim_window_min: number;
    observation_tail_bytes: number;
    landing_baseline?: { samples: number; window_min: number };
    signals: Record<string, SelectionSignal>;
  };
  /** BOTTLENECK-DOCTOR-FRONT-RED-ORDER: the landing audit class (op-landing-audit.yaml) whose PRs are `review_held_prs` · absent = unread */
  review_hold?: { audit_class: string };
  /** prescription receivers' liveness (tick file under <state>/loop-agents/) · absent = every receiver counts as alive */
  receivers?: Record<string, {
    tick: string; fresh_min: number; stalled_after_min?: number; stage?: string; liaison?: string;
  }>;
  organ_stall_action?: string;
  stand_in?: string;
  main_red_window_min?: number;
  train_tail_bytes?: number;
  unobserved_owner?: string;
  land_stage?: LandStagePolicy;
  /** BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR: a tick whose `required` metrics are null is «unmeasured», never «clear» ·
   *  a probe slower than `slow_probe_ms` is named in the report */
  probe_limits?: Partial<Record<'idle' | 'job_kind_zero_success' | 'green_outside_queue', { timeout_ms: number; ttl_min: number; fail_ttl_min?: number }>>;
  measure?: { required: string[]; slow_probe_ms: number };
  /** BOTTLENECK-DOCTOR-STALE-CAUSE-FU ①: an open case whose cause evidence (its risk row's dist key · field) reads 0 on this many
   *  consecutive ticks is closed as «symptom gone» — 12-17 land-ratchet 41 h · land-merge-conflict 42 h stayed open with 0 rows.
   *  Absent = never closes on symptom. */
  symptom_gone_ticks?: number;
  /** BOTTLENECK-DOCTOR-STALE-CAUSE-FU ②: a standing park counts in `land.parks` only when its newest park/park-renew row is this fresh
   *  (live cars renew every train pass) — 12-17 161 conflict parks from 12-04 never got an unpark row and ranked land-park-conflict #1
   *  while the last hour parked review-hold only. Absent = every standing park counts. */
  park_fresh_min?: number;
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
export interface Probe { ms: number; ok: boolean; error?: string; cached_at?: string }
export interface Facts {
  at: number;
  probes?: Record<string, Probe>;
  metrics: Record<string, number | null>;
  ineffective?: Record<string, number>;
  risk: Snapshot;
  overloadedHosts: string[];
  throughputAt: string | null;
  landsSource?: string;
  /** PIPELINE-STAGE-CAPACITY-OWNER: this tick's stage throughput table (absent = not measured this tick) */
  capacity?: StageTable;
  refusalPurpose?: string;
}
export interface Candidate {
  stage: string;
  owner: string | null;
  action: string;
  cause_key: string;
  metric: string;
  bound: number;
  below: boolean;
  inclusive?: boolean;
  cause_reason?: string;
  score: number;
  mail_priority?: number;
}
export interface ObservationRx {
  action: string;
  owner: string;
  delivered_to?: string;
  deadline_at: string;
  signal: string;
  evidence: { reading: number | null; bound: number; reason?: string; verify: string };
}
export interface NonBindingRed {
  metric: string;
  cause: string;
  reason: string;
}
export interface Draft extends Candidate {
  owner: string;
  due_at: string;
  verify: string;
}

/** BOTTLENECK-DOCTOR-STALE-CAUSE-FU ①: the cause's own evidence count now — its dist key (0 when the dist was read without it) or
 *  its field · null = the source was not read this tick (unmeasured never closes a case). */
export function symptomCount(row: Bottleneck, snapshot: Snapshot): number | null {
  if (row.dist && row.key !== null) {
    const counts = distOf(snapshot, row.dist);
    return counts ? counts[row.key] ?? 0 : null;
  }
  return row.field ? numField(snapshot, row.field) : null;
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

/** Council can read the ready demand assessment from the doctor's observation. */
export function readyBinding(metrics: Facts['metrics'], policy: DoctorPolicy, at: number): number | null {
  const conditions = policy.selection?.signals.ready_to_claim_per_hour?.binding_when;
  const binding = assessBinding(conditions, { doctor: { ok: true, value: { metrics } } }, at);
  return binding && !binding.unmeasured ? Number(binding.evidence.length > 0) : null;
}

export function doctorReadings(facts: Facts): Readings {
  const at = new Date(facts.at).toISOString();
  const metrics = facts.metrics;
  return { doctor: { ok: true, value: { at, metrics } }, job_capacity: { ok: true, value: { last: { at, lanes: [{
    lane: 'test-run', oldestAgeMin: metrics.test_run_oldest_wait, queued: metrics.test_run_queued, running: metrics.test_run_running,
  }] } } } };
}

export function testRunQueueReason(metrics: Facts['metrics'], policy?: DoctorPolicy, at = Date.now()): string | undefined {
  if (!Object.hasOwn(metrics, 'test_run_queued') && !Object.hasOwn(metrics, 'test_run_oldest_wait') &&
    !Object.hasOwn(metrics, 'test_run_queued_not_running')) return undefined;
  if (metrics.test_run_queued == null) return 'test-run 큐 미측정';
  if (metrics.test_run_queued === 0) return 'test-run 큐 0';
  const missing = Object.entries(policy?.checks ?? {}).flatMap(([metric, check]) => {
    if (!metric.startsWith('test_run_') || !check.signal) return [];
    const verdict = evalSignal(check.signal, doctorReadings({ at, metrics } as Facts), at);
    return verdict.values.flatMap((value, i) => value === null ? [check.signal!.all[i]?.measure.path ?? metric] : []);
  });
  return missing.length ? `test-run 미측정: ${[...new Set(missing)].join(', ')}` : undefined;
}

export function decide(facts: Facts, policy: DoctorPolicy, risk: RiskPolicy, targets: ThroughputTargets, owners: Readonly<Record<string, string>>): {
  candidates: Candidate[]; ignite: boolean; nonBinding?: NonBindingRed;
} {
  const { metrics } = facts;
  targets = { ...targets, landsPerHour: metrics['target:lands_per_hour'] ?? targets.landsPerHour };
  const readings = doctorReadings(facts);
  const measuredRed = Object.entries(policy.checks).flatMap(([metric, check]) => {
    const value = facts.metrics[metric];
    const bound = check.target ? targets[check.target] : check.at_least ?? check.max;
    if (value == null || bound === undefined || !Number.isFinite(value)) return [];
    if (check.signal) {
      if (evalSignal(check.signal, readings, facts.at).red !== true) return [];
    } else if (check.target ? value >= bound : check.at_least === undefined ? value <= bound : value < bound) return [];
    const row = risk.bottlenecks.find(row => row.id === check.risk);
    return [{ ...(check.at_least === undefined ? {} : { inclusive: true }), stage: check.stage, metric, bound, below: Boolean(check.target),
      owner: row?.owner ?? (check.liaison ? owners[check.liaison] : undefined) ?? null,
      action: row?.knob ?? check.action, cause_key: row?.id ?? check.cause ?? metric, score: row ? share(row, facts.risk) : 0,
      ...(check.mail_priority === undefined ? {} : { mail_priority: check.mail_priority }) }];
  });
  const bindingByMetric = new Map(measuredRed.map(({ metric }) => [
    metric, assessBinding(policy.selection?.signals[metric]?.binding_when, readings, facts.at),
  ]));
  const impactByMetric = new Map(measuredRed.map(({ metric }) => [
    metric, assessLandingImpact(policy.selection?.signals[metric]?.landing_impact, readings, facts.at),
  ]));
  const { red, direct, impactOverride, impactRanked, skipped, nonBinding } = selectBindingReds(measuredRed.map(candidate => ({
    candidate, metric: candidate.metric, binding: bindingByMetric.get(candidate.metric)?.evidence,
    bindingUnmeasured: bindingByMetric.get(candidate.metric)?.unmeasured,
    direct: policy.selection?.signals[candidate.metric]?.throughput_direct, landingImpact: impactByMetric.get(candidate.metric), misses: facts.ineffective?.[candidate.metric],
  })), policy.order, policy.selection?.no_improvement_after, policy.selection?.impact_over_direct_ratio);
  const reasoned = (candidates: Candidate[], ignite: boolean) => ({
    candidates: candidates.map(candidate => {
      const spec = policy.selection?.signals[candidate.metric];
      const binding = bindingByMetric.get(candidate.metric);
      const directEvidence = candidate.metric === 'review_tick_health'
        ? ['review_tick_gap_min', 'review_backoff_sec']
          .filter(key => facts.metrics[key] != null).map(key => `${key}=${facts.metrics[key]}`)
        : [];
      const reasons = [
        spec?.throughput_direct ? `${candidate.metric}=${facts.metrics[candidate.metric]} directly constrains throughput` : null,
        binding?.unmeasured ? `${candidate.metric} 수요 조건 미측정`
          : binding?.evidence.length ? `binding: ${binding.evidence.join(', ')}` : `binding: ${candidate.metric}=${facts.metrics[candidate.metric]} ${candidate.below ? '<' : candidate.inclusive ? '≥' : '>'} ${candidate.bound}`,
        ...directEvidence, impactByMetric.get(candidate.metric)?.evidence, ...skipped, testRunQueueReason(metrics, policy, facts.at),
      ].filter(Boolean);
      return reasons.length ? { ...candidate, cause_reason: reasons.join(' · ') } : candidate;
    }), ignite,
  });
  const main = measuredRed.find(check => check.stage === 'main');
  if (main) return reasoned([main], !main.owner);
  // Simultaneous stops use the receiver order declared in the policy.
  const stalled = measuredRed.find(check => check.metric.startsWith(ORGAN_STALL_PREFIX));
  if (stalled) return reasoned([stalled], !stalled.owner);
  // The ledger already applied the policy window and threshold. Keep one cause across stage changes.
  const count = metrics.consecutive_capacity_refusals;
  if (facts.refusalPurpose && count) {
    const ratio = metrics.infra_red_ratio;
    const broken = ratio != null && ratio >= 1 - ratio;
    const owner = owners['자원-부하'] ?? null;
    return { ignite: !owner, candidates: [{
      stage: 'resources', owner, metric: 'consecutive_capacity_refusals', bound: 0, below: false,
      cause_key: 'consecutive-capacity-refusals', score: count,
      action: ratio == null ? 'Restore land refusal observation before choosing infrastructure or capacity action.'
        : broken ? 'Repair failing infrastructure before adding hosts.' : 'Check the guardian catalog and spot supply.',
      cause_reason: `${facts.refusalPurpose} · ${count} consecutive capacity refusals · infra-RED ratio ${ratio ?? 'unknown'}`,
    }] };
  }
  const land = policy.land_stage;
  const protectedStage = red.some(check => (land?.preempt_after ?? []).includes(check.stage));
  // PIPELINE-STAGE-CAPACITY-OWNER (대표 12-18 13:0x): lands short → the front-most stage whose throughput is below its back-solved target
  // is the bottleneck (12-18: hands submitted 0/h and review fell to 4/h while the refusal ledger said «merge conflict»). A red main and a
  // train stall (cars wait, nothing lands) still come first — the stall is the land door itself.
  const capacity = capacityCandidate(facts);
  const preemptRed = red.some(check => policy.checks[check.metric]?.preempt);
  if (capacity && !protectedStage && !preemptRed) return { candidates: [capacity], ignite: !capacity.owner };
  // upstream supplied ⊕ land red → the upstream stages are not the bottleneck (their own reds stay visible in the metrics)
  const skip = new Set(land && upstreamSupplied(facts, policy, targets) && red.some(check => check.stage === land.stage) ? land.skip_when_supplied : []);
  const priority = impactOverride && !skip.has(impactOverride.stage) ? impactOverride : direct;
  if (priority && !protectedStage) return reasoned([priority], !priority.owner);
  const preempt = red.find(check => policy.checks[check.metric]?.preempt);
  if (preempt && !protectedStage) return reasoned([preempt], !preempt.owner);
  const impact = protectedStage ? undefined : impactRanked.find(check => !skip.has(check.stage));
  if (impact) return reasoned([impact], !impact.owner);
  const stage = policy.order.find(stage => !skip.has(stage) && red.some(check => check.stage === stage));
  const fallback = red.find(check => check.stage === stage);
  if (!fallback) {
    const retained = nonBinding[0];
    return { candidates: [], ignite: false, ...(retained ? {
      nonBinding: { metric: retained.candidate.metric, cause: retained.candidate.cause_key, reason: retained.reason },
    } : {}) };
  }
  const binding = red.find(check => check.stage === stage && policy.selection?.signals[check.metric]?.binding_when?.length);
  if (binding) return reasoned([binding], !binding.owner);
  // BOTTLENECK-DOCTOR-FRONT-RED-ORDER: a red check that names its own cause with no risk row of that id (review-hold) is a direct
  // measurement of the cause — it outranks a cause inferred from a refusal share in the same stage (land-pregate-red on review)
  const named = red.filter(check => check.stage === stage && policy.checks[check.metric]?.cause && !risk.bottlenecks.some(row => row.id === check.cause_key));
  if (named.length) return reasoned(named, named.length > 1 || !named[0]!.owner);
  const ranked = risk.bottlenecks.flatMap(row => {
    if ((policy.stage_aliases[row.stage] ?? row.stage) !== stage) return [];
    const threshold = policy.refusal_at_least?.[row.id];
    if (threshold !== undefined && row.id in metrics && (metrics[row.id] ?? -Infinity) < threshold) return [];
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
  return reasoned(candidates, candidates.length > 1 || (!ranked.length && fallback.below) || !fallback.owner);
}

/** The capacity table's front red as a doctor candidate (owner = the stage's liaison-map A · verify = its throughput ≥ target). */
export function capacityCandidate(facts: Facts): Candidate | null {
  const t = facts.capacity;
  if (!t) return null;
  const verdict = t.throughputVerdict ?? t.verdict;
  if (verdict.state !== 'front' || !verdict.front) return null;
  const row = t.stages.find(s => s.id === verdict.front);
  if (row?.overload) return { stage: row.doctorStage, owner: row.owner, action: `Request room via ${row.lever}`,
    cause_key: 'stage-capacity:pregate', metric: 'pregate_overload', bound: 0, below: false, score: 1, cause_reason: row.why };
  if (!row || row.value === null || row.target === null) return null;
  const chain = t.stages.map(s => `${s.id} ${s.value ?? '?'}/${s.target ?? '?'}${s.red ? '🔴' : ''}`).join(' → ');
  return { stage: row.doctorStage, owner: row.owner || null, action: row.action, cause_key: `stage-capacity:${row.id}`, metric: stageThroughputMetric(row.id),
    bound: row.target, below: true, score: 1,
    cause_reason: `가장 앞 빨강 = ${row.id}(${row.why}) · 단계 표 ${chain} · 전환율 ${Object.entries(t.rates).map(([k, r]) => `${k}=${r.value}${r.source === 'default' ? '(기본)' : ''}`).join(' ')}` };
}

/** Apply current evidence to persisted prescriptions too, including pre-migration failed rungs. */
export function verification(row: Candidate, policy: DoctorPolicy, facts?: Facts) {
  const threshold = policy.refusal_at_least?.[row.cause_key];
  if (threshold !== undefined) return { metric: row.cause_key, below: false, inclusive: true,
    bound: threshold, verify: `${row.cause_key}<${threshold}` };
  const bound = row.below ? facts?.metrics[`target:${row.metric}`] ?? row.bound : row.bound;
  const operator = row.below ? '>=' : row.inclusive ? '<' : bound === 0 ? '==' : '<=';
  return { metric: row.metric, below: row.below, bound, verify: `${row.metric}${operator}${bound}` };
}

export function draft(candidate: Candidate | undefined, now: number, policy: DoctorPolicy): Draft | null {
  if (!candidate?.owner || candidate.owner === 'OP') return null;
  return { ...candidate, ...verification(candidate, policy), owner: candidate.owner,
    due_at: new Date(now + policy.due_min * MINUTE).toISOString() };
}

export function recovered(row: Candidate, facts: Facts): boolean {
  const value = facts.metrics[row.metric];
  return value != null && Number.isFinite(value) && (row.below ? value >= row.bound : row.inclusive ? value < row.bound : value <= row.bound);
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
