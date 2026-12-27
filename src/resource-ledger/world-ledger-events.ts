import { validBodyCostEvent, type BodyCostEvent } from './body-cost-event.js';
// WORLD-REGISTRY events inside the lease ledger (resource-ledger/events.jsonl) — not a new ledger
// (LOOP-AGENTS §1 «정본 원장 넷 · 새 tsv/json 원장 금지» · FEDERATION-ORG-SYSTEM-1127 v2: WORLD-REGISTRY = 임대 장부 확장).
//   world-actor : one declaration of an actor's fields — `mode: owner` (an owner / guardian sub-agent / elanous tool registers)
//                 or `mode: discover` (a sweep saw it first / saw a static field change). Owner fields win over discover.
//   world-sweep : one enumeration of one scope (a host probe, or `registries` = loops · beats · els panes · host-registry):
//                 ok/error · ids that appeared · ids that went away · heartbeats that moved. Deltas only, so a quiet sweep is ~150 bytes.
// Pure: types + validation only (resource-ledger.ts validates every line with this before it accepts or appends it).
import { isDeclaredState, isWorldKind, type DeclaredState, type WorldKind } from './world-types.js';

export interface WorldActorFields {
  id: string;
  kind: WorldKind;
  mode: 'owner' | 'discover';
  registered?: boolean;
  declaredState?: DeclaredState;
  purpose?: string | null;
  owner?: string | null;
  subject?: string | null;
  wake?: string | null;
  kpi?: string | null;
  heartbeatSource?: string | null;
  slaMin?: number | null;
  host?: string | null;
  meta?: Record<string, unknown>;
}

export type WorldActorEvent = { event: 'world-actor'; at: string; by: string; actor: WorldActorFields; checkpointCreatedAt?: string };
export type WorldSweepEvent = {
  event: 'world-sweep'; at: string; by: string; scope: string; ok: boolean; error?: string;
  appeared: string[]; gone: string[]; beats: Record<string, string>; counts: Record<string, number>;
};
/** One control act on an actor (pause · resume · demote) — audited whether it applied, was refused or failed; `undo` names
 *  the reverse act so every applied control is reversible. Nothing here deletes an actor (retire=never). */
export const WORLD_CONTROL_ACTIONS = ['pause', 'resume', 'demote'] as const;
export type WorldControlAction = typeof WORLD_CONTROL_ACTIONS[number];
export type WorldControlEvent = {
  event: 'world-control'; at: string; by: string; actorId: string; action: WorldControlAction; to?: string; reason: string;
  result: 'applied' | 'refused' | 'failed'; detail: string; undo?: string;
};
/** HOSTS-FROM-REGISTRY-TAGS — a host registry write that did not apply: a seat outside the writers proposed it (`proposed`),
 *  or a writer asked for something the schema / authority refuses (`refused`). The audit row for every non-applied write;
 *  an applied write is its own `world-actor` row (by · at · meta.registryReason). Folded by nothing — read by `eln world host proposals`. */
export type WorldHostProposalEvent = {
  event: 'world-host-proposal'; at: string; by: string; host: string; op: string; change: Record<string, unknown>; reason: string;
  result: 'proposed' | 'refused'; why: string;
  /** GUARDIAN-DIRECTOR-PRIORITY: the els server confirmed the proposer's pane seat equals `by` (absent = not checked). Only a
   *  confirmed DIRECTOR/OP proposal jumps the guardian's queue — a typed `--by DIRECTOR` is still a proposal, never a priority. */
  byConfirmed?: boolean;
};
/** HOST-CHANGE-RECORD (대표 12-06 18:0x · 18:1x · 18:2x) — one machine change (a cloud VM started / stopped / deleted, a machine
 *  rebooted / enrolled / retired / updated) recorded through the one door (`eln world host record` · `eln guardian vm record` ·
 *  POST /v1/world/hosts/change) or observed by GUARDIAN's reconcile (a console / cloud CLI change nobody recorded). `key` is the
 *  dedupe identity: the same key is never written twice. Folded by src/resource-ledger/host-change.ts (not by foldWorld). */
/** The HQ nexus route a machine that is not the HQ posts a change to (machine token) — client and server read this one constant. */
export const HOST_CHANGE_ROUTE = '/v1/world/hosts/change';
export const HOST_CHANGES = ['started', 'stopped', 'deleted', 'rebooted', 'enrolled', 'retired', 'updated'] as const;
export type HostChange = typeof HOST_CHANGES[number];
/** reported = a person / agent said it · out-of-band = reconcile saw the cloud differ from every record · door = reconcile carried
 *  a cloud-vm.sh meter row (the official start/stop door) into the world ledger · baseline = the first observation of a host. */
export const HOST_CHANGE_ORIGINS = ['reported', 'out-of-band', 'door', 'baseline'] as const;
export type HostChangeOrigin = typeof HOST_CHANGE_ORIGINS[number];
export type WorldHostChangeEvent = {
  event: 'world-host-change'; at: string; by: string; host: string; change: HostChange; reason: string; source: string;
  origin: HostChangeOrigin; key: string;
  /** when the change happened (`--at` · the audit time · the meter row) — `at` is when it was recorded */
  observedAt?: string; provider?: string; instanceId?: string;
  /** the cloud audit log's principal for an out-of-band change (CloudTrail userIdentity · GCP principalEmail) */
  actor?: string; actorAt?: string;
};
/** GUARDIAN's cognition of one change row (`changeKey`): what it understood and what it did · `no-action` names why. */
export type WorldHostCognitionEvent = {
  event: 'world-host-cognition'; at: string; by: string; host: string; changeKey: string; cognition: string; action: string;
  result: 'acted' | 'no-action' | 'failed';
};
/** Daily capacity review. A proposal records evidence for OP and has no lifecycle effect. */
export type WorldOnDemandReviewEvent = {
  event: 'world-on-demand-review'; at: string; by: string; host: string; day: string;
  decision: 'keep' | 'drain-proposal'; reason: string;
  justification: { workKind: string; spotUnfitReason: string; reviewDate: string } | null;
};
/** HOST-HEALTH-ONE-WRITER-GUARDIAN (대표 12-09 17:0x) — one observation of one host by any observer (gate desk push · ssh · tailnet ·
 *  the guardian's own probe · a world sweep scope). Observers only append these; the guardian's tick folds them into the one
 *  registry health write (src/kit/host-liveness/observations.ts · graphs/policies/host-liveness.yaml `observations:`).
 *  Not folded by foldWorld (not in WorldLedgerEvent) — read by the guardian tick only. */
export const HOST_OBSERVATION_SIGNALS = ['ssh', 'push', 'tailnet', 'probe', 'sweep', 'train-shard'] as const;
export type HostObservationSignal = typeof HOST_OBSERVATION_SIGNALS[number];
export type WorldHostObservationEvent = {
  event: 'world-host-observation'; at: string; by: string; host: string; signal: HostObservationSignal; ok: boolean; source: string;
  /** the transport's exit code on a failure (git push 128 · ssh 255) */
  rc?: number; detail?: string;
};
/** HOST-RECOVERED-TRIGGER (대표 12-16) — one experiment waiting for a host to come back (`op: wait` · the guardian writes it through
 *  `eln world host experiment`) · withdrawn (`cancel`) · started by the recovered trigger (`start` · consumes the wait) · or held
 *  because the host lacks the run tag (`hold` · the wait stays). `recipe` names graphs/policies/host-liveness.yaml `recovered.recipes`.
 *  Not folded by foldWorld — read by src/kit/host-liveness/recovered.ts only. */
export const HOST_EXPERIMENT_OPS = ['wait', 'cancel', 'start', 'hold'] as const;
export type HostExperimentOp = typeof HOST_EXPERIMENT_OPS[number];
export type WorldHostExperimentEvent = {
  event: 'world-host-experiment'; at: string; by: string; host: string; experiment: string; recipe: string; op: HostExperimentOp; reason: string;
  /** start: the launched child (pid · log) or why the launch failed */
  detail?: string; ok?: boolean;
};
export type FixedVmCost = {
  event: 'guardian-fixed-vm'; at: string; by: string; host: string; instanceType: string | null;
  since: string; decision: 'adopt' | 'unknown-cost-breach' | 'end'; hourlyUsd: number | null;
};

export type WorldSpotWorkReviewEvent = {
  event: 'world-spot-work-review'; at: string; by: string; day: string;
  workKind: 'impl' | 'pregate' | 'shard' | 'review' | 'relay' | 'maint';
  windowStart: string; counts: { spot: number; fixed: number; local: number; unknown: number } | null;
  spotCapablePercent: number | null;
  fixedOnly: Array<{ workKind: string; reason: string; reviewDate: string }>;
};

export type WorldLedgerEvent = FixedVmCost | BodyCostEvent | WorldActorEvent | WorldSweepEvent | WorldControlEvent | WorldHostProposalEvent | WorldHostChangeEvent | WorldHostCognitionEvent | WorldOnDemandReviewEvent | WorldSpotWorkReviewEvent;

export const WORLD_LEDGER_EVENT_TYPES = ['body-cost', 'world-actor', 'world-sweep', 'world-control', 'world-host-proposal', 'world-host-change', 'world-host-cognition', 'world-host-observation', 'world-host-experiment', 'world-on-demand-review', 'world-spot-work-review', 'guardian-fixed-vm'] as const;

const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const optText = (v: unknown, max = 1000) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ts = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));

export function validWorldActorFields(a: unknown): a is WorldActorFields {
  if (!isRec(a)) return false;
  return text(a.id, 300) && isWorldKind(a.kind) && (a.mode === 'owner' || a.mode === 'discover')
    && (a.registered === undefined || typeof a.registered === 'boolean')
    && (a.declaredState === undefined || isDeclaredState(a.declaredState))
    && ['purpose', 'owner', 'subject', 'wake', 'kpi', 'heartbeatSource', 'host'].every(k => optText(a[k]))
    && (a.slaMin === undefined || a.slaMin === null || (typeof a.slaMin === 'number' && Number.isFinite(a.slaMin) && a.slaMin >= 0))
    && (a.meta === undefined || isRec(a.meta));
}

/** Validate one parsed ledger row of a world event type. */
export function validWorldLedgerEvent(row: Record<string, unknown>): boolean {
  if (row.event === 'body-cost') return validBodyCostEvent(row);
  if (!ts(row.at) || !text(row.by, 200)) return false;
  if (row.event === 'guardian-fixed-vm') {
    return text(row.host, 300) && ts(row.since) && optText(row.instanceType)
      && (row.decision === 'adopt' ? typeof row.hourlyUsd === 'number' && Number.isFinite(row.hourlyUsd) && row.hourlyUsd > 0
        : (row.decision === 'unknown-cost-breach' || row.decision === 'end') && row.hourlyUsd === null);
  }
  if (row.event === 'world-on-demand-review') {
    const evidence = row.justification;
    return text(row.host, 300) && text(row.day, 10) && text(row.reason, 1000)
      && (row.decision === 'keep' || row.decision === 'drain-proposal')
      && (evidence === null ? row.decision === 'drain-proposal' : isRec(evidence)
        && text(evidence.workKind, Infinity) && text(evidence.spotUnfitReason, Infinity) && text(evidence.reviewDate, 10));
  }
  if (row.event === 'world-spot-work-review') {
    const counts = row.counts;
    return text(row.day, 10) && ts(row.windowStart)
      && ['impl', 'pregate', 'shard', 'review', 'relay', 'maint'].includes(String(row.workKind))
      && (counts === null || (isRec(counts) && ['spot', 'fixed', 'local', 'unknown'].every(k => Number.isSafeInteger(counts[k]) && Number(counts[k]) >= 0)))
      && (row.spotCapablePercent === null || (typeof row.spotCapablePercent === 'number' && Number.isFinite(row.spotCapablePercent) && row.spotCapablePercent >= 0 && row.spotCapablePercent <= 100))
      && Array.isArray(row.fixedOnly) && row.fixedOnly.every(x => isRec(x) && text(x.workKind, 1000) && text(x.reason, 1000) && text(x.reviewDate, 10));
  }
  if (row.event === 'world-actor') return validWorldActorFields(row.actor) && (row.checkpointCreatedAt === undefined || ts(row.checkpointCreatedAt));
  if (row.event === 'world-sweep') {
    return text(row.scope, 200) && typeof row.ok === 'boolean' && optText(row.error)
      && Array.isArray(row.appeared) && row.appeared.every(id => text(id, 300))
      && Array.isArray(row.gone) && row.gone.every(id => text(id, 300))
      && isRec(row.beats) && Object.entries(row.beats).every(([id, at]) => text(id, 300) && ts(at))
      && isRec(row.counts) && Object.values(row.counts).every(n => Number.isSafeInteger(n) && Number(n) >= 0);
  }
  if (row.event === 'world-host-proposal') {
    return text(row.host, 200) && text(row.op, 40) && isRec(row.change) && text(row.reason, 1000)
      && (row.result === 'proposed' || row.result === 'refused') && typeof row.why === 'string' && row.why.length <= 2000
      && (row.byConfirmed === undefined || typeof row.byConfirmed === 'boolean');
  }
  if (row.event === 'world-host-change') {
    return text(row.host, 200) && (HOST_CHANGES as readonly string[]).includes(String(row.change)) && text(row.reason, 1000)
      && text(row.source, 200) && (HOST_CHANGE_ORIGINS as readonly string[]).includes(String(row.origin)) && text(row.key, 400)
      && (row.observedAt === undefined || ts(row.observedAt)) && optText(row.provider, 40) && optText(row.instanceId, 200)
      && optText(row.actor, 300) && (row.actorAt === undefined || ts(row.actorAt));
  }
  if (row.event === 'world-host-observation') {
    return text(row.host, 200) && (HOST_OBSERVATION_SIGNALS as readonly string[]).includes(String(row.signal)) && typeof row.ok === 'boolean'
      && text(row.source, 200) && (row.rc === undefined || Number.isSafeInteger(row.rc)) && optText(row.detail, 300);
  }
  if (row.event === 'world-host-experiment') {
    return text(row.host, 200) && /^[A-Za-z0-9][\w.:-]{0,79}$/u.test(String(row.experiment)) && /^[a-z0-9][\w-]{0,79}$/u.test(String(row.recipe))
      && (HOST_EXPERIMENT_OPS as readonly string[]).includes(String(row.op)) && text(row.reason, 1000) && optText(row.detail, 1000)
      && (row.ok === undefined || typeof row.ok === 'boolean');
  }
  if (row.event === 'world-host-cognition') {
    return text(row.host, 200) && text(row.changeKey, 400) && text(row.cognition, 1000) && text(row.action, 1000)
      && ['acted', 'no-action', 'failed'].includes(String(row.result));
  }
  if (row.event === 'world-control') {
    return text(row.actorId, 300) && typeof row.action === 'string' && (WORLD_CONTROL_ACTIONS as readonly string[]).includes(row.action)
      && optText(row.to, 40) && text(row.reason, 1000) && ['applied', 'refused', 'failed'].includes(String(row.result))
      && typeof row.detail === 'string' && row.detail.length <= 2000 && optText(row.undo, 400);
  }
  return false;
}
