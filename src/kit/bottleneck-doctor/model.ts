import type { Snapshot } from '../risk-phase/index.js';
import type { Signal, SelectionSignal } from '../pipeline-council/index.js';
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
  decide_tick: string;
  stage: string;
  window_min: number;
  upstream_metric: string;
  upstream_target: keyof ThroughputTargets;
  upstream_supplied_ratio: number;
  skip_when_supplied: string[];
  preempt_after: string[];
}
export interface DoctorPolicy {
  hq_overload_infra?: { enabled: boolean; host: string; infra_ratio_at_least: number; cause: string; action: string };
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
    /** Accountable owner at exhaustion. Mail follows the action door. */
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
export interface Probe { ms: number; ok: boolean; error?: string; absence?: string; cached_at?: string }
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
