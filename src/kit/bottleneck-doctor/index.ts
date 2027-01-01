import type { Bottleneck, RiskPolicy, Snapshot } from '../risk-phase/index.js';
import { distOf, numField } from '../risk-phase/index.js';
import { assessBinding, assessLandingImpact, evalSignal, selectBindingReds, type Readings } from '../pipeline-council/index.js';
import type { ThroughputTargets } from '../stage-slots/live.js';
import { MINUTE, organStallMetric, stageThroughputMetric, type Candidate, type DoctorPolicy, type Draft, type Facts, type NonBindingRed } from './model.js';

export * from './model.js';
export * from './brain.js';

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
  const deferred = measuredRed.find(check => check.metric === 'land_decide_budget');
  const reasoned = (candidates: Candidate[], ignite: boolean) => ({
    candidates: candidates.map(candidate => {
      const spec = policy.selection?.signals[candidate.metric];
      const binding = bindingByMetric.get(candidate.metric);
      const evidenceKeys = candidate.metric === 'review_tick_health' ? ['review_tick_gap_min', 'review_backoff_sec']
        // A train that stands still stays the prescription; slow decisions of the same stage are named as its evidence.
        : candidate === deferred || (candidate.stage === deferred?.stage && policy.checks[candidate.metric]?.preempt) ? ['land_deferred_decides', 'land_decide_ms', 'land_decide_limit_sec'] : [];
      const directEvidence = evidenceKeys.filter(key => metrics[key] != null).map(key => `${key}=${metrics[key]}`);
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
  const hq = policy.hq_overload_infra;
  const load = metrics.hq_load_per_cpu;
  const infra = metrics.infra_red_ratio;
  const loadBound = policy.checks.host_load_per_cpu?.max;
  if (hq?.enabled && load != null && Number.isFinite(load)
      && loadBound !== undefined && load > loadBound && infra != null && Number.isFinite(infra) && infra <= 1 && infra >= hq.infra_ratio_at_least) {
    const owner = owners['자원-부하'] ?? null;
    return { ignite: !owner, candidates: [{ stage: 'resources', owner, action: hq.action, cause_key: hq.cause,
      metric: 'hq_load_per_cpu', bound: loadBound, below: false, score: infra,
      cause_reason: `HQ load/cpu ${load}; infrastructure refusal ratio ${infra}${facts.refusalPurpose ? `; ${facts.refusalPurpose}` : ''}` }] };
  }
  // Simultaneous stops use the receiver order declared in the policy.
  const stalled = measuredRed.find(check => check.metric.startsWith(organStallMetric('')));
  if (stalled) return reasoned([stalled], !stalled.owner);
  // A preempting red (the P0 train stall) is judged below as before: deferred decisions never take its place.
  if (deferred && !measuredRed.some(check => policy.checks[check.metric]?.preempt)) return reasoned([deferred], !deferred.owner);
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
