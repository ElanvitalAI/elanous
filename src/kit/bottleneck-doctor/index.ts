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
  checks: Record<string, Check>;
  review: { waiting_max: number; tick_gap_min: number; backoff_sec: number };
  /** prescription receivers' liveness (tick file under <state>/loop-agents/) · absent = every receiver counts as alive */
  receivers?: Record<string, { tick: string; fresh_min: number }>;
  stand_in?: string;
  main_red_window_min?: number;
  train_tail_bytes?: number;
  unobserved_owner?: string;
}
export interface Facts {
  at: number;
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

export function decide(facts: Facts, policy: DoctorPolicy, risk: RiskPolicy, targets: ThroughputTargets, owners: Readonly<Record<string, string>>) {
  const red = Object.entries(policy.checks).flatMap(([metric, check]) => {
    const value = facts.metrics[metric];
    const bound = check.target ? targets[check.target] : check.max;
    if (value == null || bound === undefined || !Number.isFinite(value)) return [];
    if (check.target ? value >= bound : value <= bound) return [];
    const row = risk.bottlenecks.find(row => row.id === check.risk);
    return [{ stage: check.stage, metric, bound, below: Boolean(check.target),
      owner: row?.owner ?? (check.liaison ? owners[check.liaison] : undefined) ?? null,
      action: row?.knob ?? check.action, cause_key: row?.id ?? metric, score: row ? share(row, facts.risk) : 0 }];
  });
  const stage = policy.order.find(stage => red.some(check => check.stage === stage));
  const fallback = red.find(check => check.stage === stage);
  if (!fallback) return { candidates: [], ignite: false };
  const ranked = risk.bottlenecks.flatMap(row => {
    if ((policy.stage_aliases[row.stage] ?? row.stage) !== stage) return [];
    const score = share(row, facts.risk);
    if (score <= 0) return [];
    const match = red.find(check => check.stage === stage && check.cause_key === row.id)
      ?? red.find(check => check.stage === stage && (!check.below || check.metric === (row.serves === 'lands' ? 'lands_per_hour' : 'greens_per_hour')));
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

export async function choose(candidates: readonly Candidate[], policy: DoctorPolicy, ask: (grade: string, options: readonly Candidate[]) => Promise<string | null>) {
  for (const [index, grade] of policy.brain_grades.entries()) {
    for (let attempt = 0; attempt < (index === 0 ? policy.brain_attempts : 1); attempt++) {
      const key = await ask(grade, candidates).catch(() => null);
      const selected = candidates.find(row => row.cause_key === key);
      if (selected) return selected;
    }
  }
  return candidates[0];
}
