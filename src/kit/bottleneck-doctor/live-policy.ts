// Policy loading and validation for the live doctor.
import { organId } from '../../loop-agent/organ-id.js';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { type Signal } from '../pipeline-council/index.js';
import { parseRiskPolicy } from '../risk-phase/index.js';
import { liveThroughputTargets } from '../stage-slots/live.js';
import { organStallMetric, type DoctorPolicy } from './index.js';

export function loadDoctor(root = resolve(import.meta.dir, '../../..')) {
  const path = (file: string) => join(root, 'graphs', 'policies', file);
  const read = (file: string) => parse(readFileSync(path(file), 'utf8'));
  const policy = read('cos-capacity.yaml').doctor as DoctorPolicy;
  for (const limit of Object.values(policy?.probe_limits ?? {})) {
    if (!Number.isFinite(limit.timeout_ms) || limit.timeout_ms <= 0 || !Number.isFinite(limit.ttl_min) || limit.ttl_min < 0) {
      throw new Error('Invalid bottleneck doctor probe limit');
    }
  }
  if (!policy?.order?.length || !policy.checks || !policy.brain_grades?.length) throw new Error('Invalid cos-capacity doctor policy');
  const hq = policy.hq_overload_infra;
  if (hq && (typeof hq.enabled !== 'boolean' || !hq.host?.trim() || !hq.cause?.trim() || !hq.action?.trim() ||
    !Number.isFinite(hq.infra_ratio_at_least) || hq.infra_ratio_at_least < 0 || hq.infra_ratio_at_least > 1))
    throw new Error('Invalid bottleneck doctor HQ overload policy');
  const gone = policy.symptom_gone_ticks;
  if (gone !== undefined && (!Number.isInteger(gone) || gone < 1)) throw new Error('Invalid bottleneck doctor symptom_gone_ticks: an integer >= 1');
  const parkFresh = policy.park_fresh_min;
  if (parkFresh !== undefined && (typeof parkFresh !== 'number' || !Number.isFinite(parkFresh) || parkFresh <= 0)) throw new Error('Invalid bottleneck doctor park_fresh_min: a finite number > 0');
  const council = read('pipeline-council.yaml') as { selection: Omit<NonNullable<DoctorPolicy['selection']>, 'signals'>; signals: Signal[] };
  const signalOf = (id: string) => council.signals.find(signal => signal.id === id)!;
  policy.selection = { ...council.selection, signals: Object.fromEntries(council.signals.map(signal => [signal.id, signal])) };
  for (const id of ['test_run_oldest_wait', 'test_run_queued_not_running']) {
    const signal = signalOf(id);
    const atLeast = signal.all[0]?.red.at_least;
    if (atLeast === undefined) throw new Error(`Missing at_least bound for ${id}`);
    policy.checks[id] = { stage: signal.stage, at_least: atLeast, liaison: signal.domain, action: signal.action, signal };
  }
  const risk = parseRiskPolicy(read('risk-phase.yaml'));
  const map = read('liaison-map.yaml') as { actors?: Record<string, { primary_kpi?: unknown; sla_min?: unknown }>; rnr: { domains: Record<string, { A: string }> } };
  // BD-LADDER-EXHAUSTED-ESCALATES: keep the KPI mailbox SLA as context for the door owner.
  const kpiOwners: NonNullable<DoctorPolicy['kpi_owners']> = {};
  for (const [address, actor] of Object.entries(map.actors ?? {})) {
    if (typeof actor?.primary_kpi !== 'string' || !actor.primary_kpi) continue;
    const sla = actor.sla_min;
    if (typeof sla !== 'number' || !Number.isFinite(sla) || sla < 0) throw new Error(`liaison-map actor ${address}: sla_min required for primary_kpi ${actor.primary_kpi}`);
    if (kpiOwners[actor.primary_kpi]) throw new Error(`liaison-map primary_kpi ${actor.primary_kpi} has two owners`);
    kpiOwners[actor.primary_kpi] = { address, sla_min: sla };
  }
  // Refusal counts share the land KPI mailbox.
  for (const [id, threshold] of Object.entries(policy.refusal_at_least ?? {})) {
    const cause = risk.bottlenecks.find(row => row.id === id);
    if (cause?.dist?.source !== 'land' || cause.dist.name !== 'refusals' || !cause.key || !Number.isInteger(threshold) || threshold <= 0)
      throw new Error(`Invalid refusal policy: ${id}`);
    if (kpiOwners.lands_per_hour) kpiOwners[id] = kpiOwners.lands_per_hour;
  }
  policy.kpi_owners = kpiOwners;
  const ladder = policy.escalation;
  if (ladder && (!ladder.no_door_owner?.trim() || typeof ladder.exhausted_request_owner !== 'string' || !ladder.exhausted_request_owner || typeof ladder.action_ledger !== 'string' || !ladder.action_ledger)) {
    throw new Error('Invalid bottleneck doctor escalation: no_door_owner, exhausted_request_owner and action_ledger required');
  }
  const owners = Object.fromEntries(Object.entries(map.rnr.domains).filter(([, row]) => typeof row.A === 'string').map(([key, row]) => [key, row.A]));
  for (const [organ, receiver] of Object.entries(policy.receivers ?? {})) {
    if (receiver.stalled_after_min === undefined) continue;
    const { stalled_after_min: bound, stage, liaison } = receiver;
    if (!Number.isFinite(bound) || bound <= receiver.fresh_min || !stage || !policy.order.includes(stage) ||
      !liaison || owners[liaison] !== organId(organ) || !policy.organ_stall_action) {
      throw new Error(`Invalid bottleneck doctor stall policy for ${organ}`);
    }
    policy.checks[organStallMetric(organ)] = { stage, max: bound, liaison,
      action: `${organ}: ${policy.organ_stall_action}` };
  }
  return { policy, risk, owners, targets: liveThroughputTargets(path('throughput-targets.yaml')) };
}
export type Config = ReturnType<typeof loadDoctor>;
