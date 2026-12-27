import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import type { TrainWorkerPolicy } from './train-worker-policy.js';
import { parseMachinePoolDeclarations, type MachinePoolDeclaration } from './machine-pool-inventory.js';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { refuseProductionLedgerWriteInTest } from '../harness/ledger-write-guard.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { evaluateHostLeasePolicy, HOST_LEASE_ALTERNATIVE_HOSTS } from '../kit/guard/host-lease-policy.js';
import { debug } from '../debug/log.js';
import { isRecord } from '../primitives/guards.js';
import { validWorldLedgerEvent, WORLD_LEDGER_EVENT_TYPES, type WorldLedgerEvent } from './world-ledger-events.js';
export type { WorldLedgerEvent };
import { effectiveHeldRow, isMeasurementOnly, markHeldRow, maskHeldRow, readHeldRows, writeHeldRows } from './held-overlay.js';
import { emptyWorldFold, foldWorldInto } from './world-registry.js';
import { LLM_POLICY_EVENT_TYPES, OVERRIDE_RANK, validLlmPolicyEvent, type LlmPolicyLedgerEvent } from './llm-policy-events.js';
import { ALLOC_LEDGER_EVENT_TYPES, validAllocLedgerEvent, type AllocLedgerEvent } from '../allocation/alloc-events.js';
import { HAND_LEDGER_EVENT_TYPES, validHandLedgerEvent, type HandLedgerEvent } from '../kit/hand-ledger/events.js';
import { RESOURCE_OBSERVATION_EVENT_TYPES, validResourceObservationEvent, type ResourceObservationEvent } from './resource-observation.js';
import { RESOURCE_LANES, type ResourceLane, type ResourceLease } from './resource-lease-types.js';

export { RESOURCE_LANES, type ResourceLane, type ResourceLease } from './resource-lease-types.js';
export { reconcileResourceLeases, resourceMatrix, type ResourceMeasurement, type ResourceFinding, type ResourceMatrixRow } from './resource-lease-measurement.js';

export interface WarmPoolPodReceipt {
  purpose: MachinePoolDeclaration['purpose'];
  host: string;
  podUid: string;
  digest: string;
  runtime: string;
  environment: string;
  skillPacks: Array<{ name: string; version: string }>;
  lastJob: string;
  cleanupResult: { state: 'clean' | 'unclean' | 'unknown'; procedure: string; reason: string; verifiedAt: string };
}

/** Durable host-scoped lease intent used by Guardian before remote work is dispatched. */
export interface GuardianHostLeaseRequest {
  requestId: string;
  runId: string;
  requestedBy: string;
  consumer: string;
  purpose: string;
  host: string;
  priority: string;
  expiresAt: string;
  releaseVersion?: string;
}

export type GuardianHostLeaseState = 'active' | 'released' | 'expired' | 'denied';
export interface GuardianHostLeaseRecord {
  leaseId: string;
  request: GuardianHostLeaseRequest;
  state: GuardianHostLeaseState;
  at: string;
  reason?: string;
  alternatives?: string[];
}

/** P2-4 lease kinds follow the RFC-guardian-resource-ledger §A2 registry (`host | gate-slot | pod-pool | other`). */
export const SLOT_LEASE_KINDS = ['host', 'gate-slot', 'train-slot', 'pod-pool', 'other'] as const;
export type SlotLeaseKind = typeof SLOT_LEASE_KINDS[number];

export const SLOT_LEASE_DENIED_REASON_CODES = [
  'env-image-stale', 'env-namespace', 'env-no-provider', 'capacity-unknown', 'capacity-invalid',
  'policy-untrusted', 'request-owner-mismatch',
  'invalid-request', 'ledger-unavailable',
] as const;
export type SlotLeaseDeniedReasonCode = typeof SLOT_LEASE_DENIED_REASON_CODES[number];

/** Environment-contract evidence required before any slot-lease grant (§A-L: stale image, namespace, providers). */
export interface SlotLeaseEnvironment {
  imageFresh?: boolean;
  namespace?: string;
  providersAvailable?: number;
}

export interface SlotLeaseRequest {
  requestId: string;
  kind: SlotLeaseKind;
  host: string;
  runId: string;
  consumer: string;
  purpose: string;
  ttlMs: number;
  lane?: ResourceLane;
  requiredBy?: string;
  priority?: string;
  env?: SlotLeaseEnvironment;
}

/** Read-only slot-capacity policy value; RES owns the policy, this ledger only consumes it. */
export interface SlotLeasePolicy {
  capacity: number;
  version?: string;
  /** Policy author identity; only 'RES'-authored ledger rows are trusted at grant time (JUD-2 SEC-FU 필수 2ⓐ). */
  writtenBy: string;
}

export type SlotLeaseDecision =
  | { status: 'granted'; leaseId: string; expiresAt: string; policyVersion?: string }
  | { status: 'queued'; position: number; alternatives: string[] }
  | { status: 'denied'; reasonCode: SlotLeaseDeniedReasonCode; alternatives: string[] };

export interface SlotLeaseRecord {
  leaseId: string;
  requestId: string;
  kind: SlotLeaseKind;
  host: string;
  runId: string;
  consumer: string;
  purpose: string;
  state: 'requested' | 'active' | 'queued' | 'released' | 'expired' | 'denied';
  requestedAt: string;
  lane?: ResourceLane;
  priority?: string;
  requiredBy?: string;
  expiresAt?: string;
  policyVersion?: string;
  position?: number;
  alternatives?: string[];
  reasonCode?: SlotLeaseDeniedReasonCode;
}

// TrainWorkerPolicy lives in a leaf type module so user-config/schema.ts can name it without loading this ledger (CHAIN-CUT-4).
export type { TrainWorkerPolicy } from './train-worker-policy.js';

/** A provider-reported cumulative monthly total; ingestion authority is established by its adapter. */
export interface GuardianCostSnapshot {
  measurementId: string;
  provider: string;
  month: string;
  spentKrw: number;
  measuredAt: string;
  evidenceRef: string;
}

export interface HostReadinessHeartbeat {
  host: string;
  at: string;
  /** Start of the current successful sample or failed-probe streak; at remains the latest observed tick. */
  freshnessAt?: string;
  sshAvailable: boolean;
  maintenance: boolean;
  gateProtected: boolean;
  tools: Record<string, boolean>;
  sample?: {
    loadPercent: number;
    load15Percent: number;
    memoryAvailablePercent: number;
    rootDiskUsedPercent: number;
    tmpDiskUsedPercent: number;
    rootDiskFreeGb?: number;
    tmpDiskFreeGb?: number;
    /** Raw 1-minute load average (RES patrol ceilings are absolute, «before load 100»). */
    load1?: number;
    /** bun processes and their summed RSS on the host (RES patrol leak watch). */
    bunProcesses?: number;
    bunRssMb?: number;
  };
}

/** RES-POLICY-GUARDIAN — one resource decision: the guardian's «would» (policy) or the RES tab's actual call.
 *  Shadow pairs share pairId; the report compares them (LOOP-AGENTS §2 rule 10). */
export interface ResDecisionRow {
  source: 'guardian' | 'res-tab';
  action: string;
  host: string;
  decision: 'allow' | 'deny' | 'ask';
  rule: string;
  policyVersion: string;
  pairId?: string;
  ref?: string;
  /** Who took the actual decision on a `res-tab` row (pregate.py · hosts-cli · fleet.cloud-burst …); absent = the RES tab. */
  actor?: string;
}

export type GuardianHostLeaseEvent = { event: 'guardian-host-lease'; at: string; record: GuardianHostLeaseRecord };
export type GuardianHostLeaseConflictEvent = { event: 'guardian-host-lease-conflict'; at: string; requestId: string; existingLeaseId: string; attemptedRequest: GuardianHostLeaseRequest };
export type GuardianHostLeaseAdmittedEvent = { event: 'guardian-host-lease-admitted'; at: string; leaseId: string; host: string; runId: string; consumer: string };
export type GuardianHostLeaseAdmissionDeniedEvent = { event: 'guardian-host-lease-admission-denied'; at: string; leaseId: string; host: string; runId: string; consumer: string; reason: 'lease-not-found' | 'lease-expired' | 'lease-not-active' | 'lease-owner-mismatch'; alternatives: string[] };

export type ResourceLedgerEvent =
  | { event: 'llm-proxy-call'; at: string; host: string; seat: string; purpose: string; pr?: number; model: string; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; costBasis: 'subscription' | 'reported' | 'estimate' | 'unknown'; status: 'ok' | 'error' }
  | { event: 'cloud-lifecycle'; at: string; host: string; action: 'start' | 'stop' | 'repair'; phase: 'requested' | 'confirmed' | 'failed'; actor: string; reason: string; state: 'running' | 'stopped' | 'unknown'; hourlyUsd: number | null }
  | { event: 'lease-created'; at: string; lease: ResourceLease }
  | { event: 'lease-heartbeat'; at: string; id: string; heartbeatAt: string; resources?: ResourceLease['resources'] }
  | { event: 'lease-ended'; at: string; id: string; reason: string; stoppedBy: string }
  | { event: 'lease-reaped'; at: string; id: string; expectedHeartbeatAt: string; expectedExpiresAt: string; observedAt: string; reason: 'expired-and-absent' | 'machine-disappeared' }
  | { event: 'lease.requested'; at: string; requestId: string; request: SlotLeaseRequest }
  | { event: 'lease.granted'; at: string; leaseId: string; kind: SlotLeaseKind; host: string; runId: string; consumer: string; expiresAt: string; policyVersion?: string }
  | { event: 'lease.queued'; at: string; leaseId: string; kind: SlotLeaseKind; host: string; runId: string; consumer: string; position: number; alternatives: string[] }
  | { event: 'lease.denied'; at: string; leaseId: string; requestId: string; kind: SlotLeaseKind; host: string; runId: string; consumer: string; reasonCode: SlotLeaseDeniedReasonCode; alternatives: string[] }
  | { event: 'lease.released'; at: string; leaseId: string; reason: string }
  | { event: 'lease.expired'; at: string; leaseId: string }
  | { event: 'lease.violation'; at: string; host: string; detail: string; leaseId?: string; runId?: string; consumer?: string }
  | { event: 'pool-declared'; at: string; pool: MachinePoolDeclaration }
  | { event: 'pool-pod-receipt'; at: string; receipt: WarmPoolPodReceipt }
  | GuardianHostLeaseEvent
  | GuardianHostLeaseConflictEvent
  | GuardianHostLeaseAdmittedEvent
  | GuardianHostLeaseAdmissionDeniedEvent
  | { event: 'slot-capacity-policy'; at: string; writer: 'RES'; policy: { kind: SlotLeaseKind; host: string; capacity: number; version?: string } }
  | { event: 'train-worker-policy'; at: string; policy: TrainWorkerPolicy }
  | { event: 'guardian-cost-snapshot'; at: string; snapshot: GuardianCostSnapshot }
  | { event: 'host-readiness-heartbeat'; at: string; heartbeat: HostReadinessHeartbeat }
  | { event: 'res-decision'; at: string; row: ResDecisionRow }
  // WORLD-REGISTRY — actors and sweeps ride the lease ledger (world-ledger-events.ts).
  | WorldLedgerEvent
  | LlmPolicyLedgerEvent
  // ALLOCATION-BUDGET — reserve→grant→release of LLM and host allocations ride the lease ledger (allocation/alloc-events.ts).
  | AllocLedgerEvent
  // HAND-LEDGER — append-only hand execution events & post-commit effect outbox ride the world ledger (kit/hand-ledger/events.ts).
  | HandLedgerEvent
  // RES-LEDGER-ONE-READ — phase · environment contract · VM · slots · digest · subscription observations (resource-observation.ts).
  | ResourceObservationEvent;

const LEDGER_FILE = 'resource-ledger/events.jsonl';
const validHost = (host: string) => /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(host);
const validFp = (fp: string) => /^fp_[A-Za-z0-9_-]{6,128}$/.test(fp);
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const validTimestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
function validResources(value: unknown): boolean {
  return isRecord(value) && Object.entries(value).every(([key, amount]) =>
    ['cpu', 'memoryBytes', 'shards', 'pods'].includes(key) && typeof amount === 'number' && Number.isFinite(amount) && amount >= 0);
}
function validGuardianRequest(value: unknown): value is GuardianHostLeaseRequest {
  if (!isRecord(value)) return false;
  return ['requestId', 'runId', 'requestedBy', 'consumer', 'purpose', 'host', 'priority'].every(key => validGuardianText(value[key]))
    && validHost(value.host as string) && validTimestamp(value.expiresAt)
    && (value.releaseVersion === undefined || validGuardianText(value.releaseVersion));
}

const validSlotLeaseKind = (value: unknown): value is SlotLeaseKind =>
  typeof value === 'string' && (SLOT_LEASE_KINDS as readonly string[]).includes(value);

const validSlotLeaseReasonCode = (value: unknown): value is SlotLeaseDeniedReasonCode =>
  typeof value === 'string' && (SLOT_LEASE_DENIED_REASON_CODES as readonly string[]).includes(value);

function validSlotLeaseRequest(value: unknown): value is SlotLeaseRequest {
  if (!isRecord(value)) return false;
  const env = isRecord(value.env) ? value.env : undefined;
  return validGuardianText(value.requestId) && validSlotLeaseKind(value.kind)
    && validHost(String(value.host ?? ''))
    && ['runId', 'consumer', 'purpose'].every(key => validGuardianText(value[key]))
    && positive(value.ttlMs)
    && (value.lane === undefined || RESOURCE_LANES.includes(value.lane as ResourceLane))
    && (value.requiredBy === undefined || validTimestamp(value.requiredBy))
    && (value.priority === undefined || validGuardianText(value.priority))
    && (value.env === undefined || (env !== undefined
      && (env.imageFresh === undefined || typeof env.imageFresh === 'boolean')
      // Empty or missing namespace is a representable request; the grant gate denies it as env-namespace (§A-L).
      && (env.namespace === undefined || typeof env.namespace === 'string')
      && (env.providersAvailable === undefined || (typeof env.providersAvailable === 'number'
        && Number.isFinite(env.providersAvailable) && env.providersAvailable >= 0))));
}

export function resourceLedgerPath(stateDir = elanousStateRoot()): string {
  return join(stateDir, LEDGER_FILE);
}

export interface UnknownResourceLedgerEventObservation { eventType: string; count: number }

// RESOURCE-LEDGER-TAIL-CACHE (12-07 01:1x P0 · REVIEW-LOOP ticks 5–16 min): events.jsonl is append-only and reached 147 MB; three readers
// of one loop tick (world actors · LLM policy events · lane hosts) each re-read and re-parsed the whole file — the largest CPU share of
// a tick on a starved HQ (a 23 s-CPU tick took 5 min wall at load 95). Now one process keeps the parsed events per path and parses
// only the bytes appended since (same file identity · grown · the old tail unchanged); anything else (rotated · truncated · rewritten)
// re-reads whole. Opt-in (readResourceLedgerShared): the events are deep-frozen and shared — the hot readers only fold them.
const tailCache = new Map<string, { dev: number; ino: number; size: number; tailSig: string; events: readonly ResourceLedgerEvent[] }>();
const TAIL_SIG_BYTES = 256; // 출처: #43194 enough bytes of the head and the tail to tell an appended file from a rewritten one
const overlayCache = new Map<string, { base: readonly ResourceLedgerEvent[]; signature: string; events: readonly ResourceLedgerEvent[] }>();
const overlayBases = new WeakMap<readonly ResourceLedgerEvent[], readonly ResourceLedgerEvent[]>();
const readHeldRowsFromSnapshot = (events: readonly ResourceLedgerEvent[]): readonly ResourceLedgerEvent[] => {
  const base = overlayBases.get(events);
  return base ? events.slice(base.length) : [];
};
export function resetResourceLedgerCache(): void { tailCache.clear(); overlayCache.clear(); }

function readSlice(fd: number, start: number, len: number): Buffer {
  const buf = Buffer.alloc(len);
  let off = 0;
  while (off < len) { const n = readSync(fd, buf, off, len - off, start + off); if (n <= 0) break; off += n; }
  return off === len ? buf : buf.subarray(0, off);
}

export function readResourceLedger(path = resourceLedgerPath()): ResourceLedgerEvent[] {
  if (!existsSync(path)) return [];
  return [...parseResourceLedgerEvents(readFileSync(path, 'utf8')), ...readHeldRows(path)];
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]); }
  return v;
}

/**
 * GATE-DESK-TICK-SUBTHREAD-TIMEOUT (12-18): every frozen snapshot this reader handed out. Memo readers ask `isLedgerSnapshot` instead
 * of `Object.isFrozen`: on JavaScriptCore `Object.isFrozen` walks every element of an array, so on the ~650k-row HQ ledger one call
 * cost ~0.2 s and the memo check alone was paid per lane host per pass.
 * LEDGER-SNAPSHOT-CHAIN-LEAK (12-23): members only, never a link to the snapshot a grown one came from. That link kept every older
 * copy of the row list alive through the newest one, so a resident process (a hand's chat child reads each 30 s) grew to 9 GB in hours.
 */
const sharedSnapshots = new WeakSet<readonly ResourceLedgerEvent[]>();
/** True when `events` is immutable: a snapshot of the shared reader (O(1)) or another frozen array (checked only when not one). */
export function isLedgerSnapshot(events: readonly unknown[]): boolean {
  return sharedSnapshots.has(events as readonly ResourceLedgerEvent[]) || Object.isFrozen(events);
}

/** The shared, read-only view for hot readers (#43194 review: the plain reader keeps fresh objects per call — 84 callers, some may
 *  mutate). Events are deep-frozen and shared across calls of this process; only appended whole lines are parsed. */
function readLedgerOwnShared(path: string): readonly ResourceLedgerEvent[] {
  if (!existsSync(path)) { tailCache.delete(path); return Object.freeze([]); }
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return Object.freeze(parseResourceLedgerEvents(readFileSync(path, 'utf8')).map(deepFreeze)); }
  try {
    const st = fstatSync(fd);
    const prev = tailCache.get(path);
    // the head and the tail of the cached range: an in-place rewrite changes at least one of them (appends change neither)
    const sigOf = (end: number): string => end <= 0 ? '' : `${readSlice(fd, 0, Math.min(TAIL_SIG_BYTES, end)).toString('base64')}:${readSlice(fd, Math.max(0, end - TAIL_SIG_BYTES), Math.min(TAIL_SIG_BYTES, end)).toString('base64')}`;
    let base: readonly ResourceLedgerEvent[] = [];
    let from = 0;
    if (prev && prev.dev === st.dev && prev.ino === st.ino && st.size >= prev.size && sigOf(prev.size) === prev.tailSig) {
      if (st.size === prev.size) return prev.events;
      base = prev.events; from = prev.size;
    }
    const chunk = readSlice(fd, from, st.size - from);
    // only whole lines: a writer mid-append leaves a partial last line — it is parsed on the next read
    // (a complete last line with no newline — a hand-written file — still counts: it parses as JSON)
    const lastNl = chunk.lastIndexOf(0x0a);
    const rest = chunk.subarray(lastNl + 1).toString('utf8').trim();
    let restComplete = false;
    if (rest) { try { JSON.parse(rest); restComplete = true; } catch { restComplete = false; } }
    const whole = restComplete || !rest ? chunk.length : lastNl + 1;
    const parsed = whole > 0 ? parseResourceLedgerEvents(chunk.subarray(0, whole).toString('utf8')).map(deepFreeze) : [];
    const events = from === 0 ? parsed : base.concat(parsed);
    const end = from + whole;
    Object.freeze(events);
    sharedSnapshots.add(events);
    const baseIndex = from === 0 ? undefined : slotCapacityIndexes.get(base);
    if (baseIndex) slotCapacityIndexes.set(events, foldSlotCapacity(baseIndex, parsed)); // the index moves on, the old rows do not stay
    tailCache.set(path, { dev: st.dev, ino: st.ino, size: end, tailSig: sigOf(end), events });
    return events;
  } finally { closeSync(fd); }
}

/** Ledger rows plus the latest held host measurements; the tail cache contains ledger rows only. */
export function readResourceLedgerShared(path = resourceLedgerPath()): readonly ResourceLedgerEvent[] {
  const base = readLedgerOwnShared(path);
  if (!existsSync(path)) return base;
  const held = readHeldRows(path);
  if (held.length === 0) return base;
  const signature = JSON.stringify(held);
  const cached = overlayCache.get(path);
  if (cached && cached.base === base && cached.signature === signature) return cached.events;
  const events = Object.freeze([...base, ...held.map(deepFreeze)]);
  sharedSnapshots.add(events);
  overlayBases.set(events, base);
  overlayCache.set(path, { base, signature, events });
  return events;
}

export function latestTrainWorkerPolicy(events: readonly ResourceLedgerEvent[]): TrainWorkerPolicy | undefined {
  return [...events].reverse().find((event): event is Extract<ResourceLedgerEvent, { event: 'train-worker-policy' }> =>
    event.event === 'train-worker-policy')?.policy;
}

export function recordTrainWorkerPolicy(policy: TrainWorkerPolicy, now = new Date(), path = resourceLedgerPath()): void {
  const event: ResourceLedgerEvent = { event: 'train-worker-policy', at: now.toISOString(), policy };
  parseResourceLedgerEvents(`${JSON.stringify(event)}\n`);
  withLedgerLock(path, () => appendEvent(event, path));
}

/** RES-POLICY-GUARDIAN — persist one RES decision row (guardian would / RES tab actual). */
export function recordResDecision(row: ResDecisionRow, now = new Date(), path = resourceLedgerPath()): void {
  const event: ResourceLedgerEvent = { event: 'res-decision', at: now.toISOString(), row };
  parseResourceLedgerEvents(`${JSON.stringify(event)}\n`);
  withLedgerLock(path, () => appendEvent(event, path));
}

/** Persist one validated host readiness heartbeat into the Nexus resource ledger. */
export function recordHostReadinessHeartbeat(heartbeat: HostReadinessHeartbeat, path = resourceLedgerPath()): void {
  const event: ResourceLedgerEvent = { event: 'host-readiness-heartbeat', at: heartbeat.at, heartbeat };
  parseResourceLedgerEvents(`${JSON.stringify(event)}\n`);
  withLedgerDecision(path, () => {
    const previous = decisionLedger(path).reduce<HostReadinessHeartbeat | undefined>((latest, row) => {
      if (row.event !== 'host-readiness-heartbeat' || row.heartbeat.host !== heartbeat.host) return latest;
      return !latest || Date.parse(row.heartbeat.at) >= Date.parse(latest.at) ? row.heartbeat : latest;
    }, undefined);
    // Late delivery cannot supersede a newer observation. Equal-time conflicting checks remain visible.
    if (previous && (Date.parse(heartbeat.at) < Date.parse(previous.at) || isDeepStrictEqual(previous, heartbeat))) return;
    appendEvent(event, path);
  });
}

/** GUARDIAN-BRAIN-ROUTER — persist one brain supply fact (kit/brain-door receptor ⊕ probe). Validated like every line. */
export function recordBrainObservation(event: Extract<ResourceObservationEvent, { event: 'brain-observed' }>, path = resourceLedgerPath()): void {
  parseResourceLedgerEvents(`${JSON.stringify(event)}\n`);
  withLedgerLock(path, () => appendEvent(event, path));
}

/** Resource-ledger view for callers that need explicit forward-compatibility observations. */
export function readResourceLedgerWithObservations(path = resourceLedgerPath()): {
  events: ResourceLedgerEvent[];
  unknownEvents: UnknownResourceLedgerEventObservation[];
} {
  if (!existsSync(path)) return { events: [], unknownEvents: [] };
  const parsed = parseResourceLedgerEventsWithObservations(readFileSync(path, 'utf8'));
  logUnknownResourceLedgerEvents(parsed.unknownEvents);
  parsed.events.push(...readHeldRows(path));
  return parsed;
}

const KNOWN_RESOURCE_LEDGER_EVENT_TYPES = new Set([
  'llm-proxy-call', 'cloud-lifecycle',
  'lease-created', 'lease-heartbeat', 'lease-ended', 'lease-reaped', 'pool-declared', 'pool-pod-receipt',
  'lease.requested', 'lease.granted', 'lease.queued', 'lease.denied', 'lease.released', 'lease.expired', 'lease.violation',
  'guardian-host-lease', 'guardian-host-lease-conflict', 'guardian-host-lease-admitted', 'guardian-host-lease-admission-denied',
  'train-worker-policy', 'guardian-cost-snapshot', 'host-readiness-heartbeat', 'slot-capacity-policy', 'res-decision',
  ...WORLD_LEDGER_EVENT_TYPES,
  ...LLM_POLICY_EVENT_TYPES,
  ...ALLOC_LEDGER_EVENT_TYPES,
  ...RESOURCE_OBSERVATION_EVENT_TYPES,
  ...HAND_LEDGER_EVENT_TYPES,
]);

/** `skipNewerObservations`: a resident process reads rows that a newer build writes. An observation row whose shape it does not know is
 *  counted and skipped, as a new event type already is (LEDGER-NEWER-ROW: the relay lost every ledger host to one such row on 12-22). */
export function parseResourceLedgerEvents(text: string, o: { skipNewerObservations?: boolean } = {}): ResourceLedgerEvent[] {
  const parsed = parseResourceLedgerEventsWithObservations(text, o.skipNewerObservations);
  logUnknownResourceLedgerEvents(parsed.unknownEvents);
  return parsed.events;
}

function parseResourceLedgerEventsWithObservations(text: string, skipNewerObservations = false): {
  events: ResourceLedgerEvent[];
  unknownEvents: UnknownResourceLedgerEventObservation[];
} {
  const events: ResourceLedgerEvent[] = [];
  const unknownCounts = new Map<string, number>();
  for (const [index, line] of text.split(/\r?\n/).filter(Boolean).entries()) {
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new Error(`resource ledger malformed at line ${index + 1}`); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`resource ledger invalid event at line ${index + 1}`);
    }
    const eventType = (value as { event?: unknown }).event;
    if (typeof eventType !== 'string' || eventType.length === 0)
      throw new Error(`resource ledger invalid event at line ${index + 1}`);
    if (!KNOWN_RESOURCE_LEDGER_EVENT_TYPES.has(eventType)) {
      unknownCounts.set(eventType, (unknownCounts.get(eventType) ?? 0) + 1);
      continue;
    }
    const row = value as Record<string, unknown>;
    if (!validTimestamp(row.at)) throw new Error(`resource ledger invalid event at line ${index + 1}`);
    if (eventType === 'cloud-lifecycle') {
      if (!validHost(String(row.host ?? '')) || !validGuardianText(row.actor) || !validGuardianText(row.reason)
        || !['start', 'stop', 'repair'].includes(String(row.action))
        || !['requested', 'confirmed', 'failed'].includes(String(row.phase))
        || !['running', 'stopped', 'unknown'].includes(String(row.state))
        || !(row.hourlyUsd === null || (typeof row.hourlyUsd === 'number' && Number.isFinite(row.hourlyUsd) && row.hourlyUsd >= 0)))
        throw new Error(`resource ledger invalid cloud lifecycle at line ${index + 1}`);
    }
    if (eventType === 'lease-created') {
      const lease = row.lease;
      if (!isRecord(lease) || !validGuardianText(lease.id) || !validFp(String(lease.fp ?? ''))
        || !validHost(String(lease.host ?? '')) || !RESOURCE_LANES.includes(lease.lane as ResourceLane)
        || !validResources(lease.resources) || !isRecord(lease.mission) || !positive(lease.ttlMs)
        || !validTimestamp(lease.heartbeatAt) || !validTimestamp(lease.startedAt)
        || (lease.mission.pr !== undefined && (!Number.isSafeInteger(lease.mission.pr) || Number(lease.mission.pr) < 1)))
        throw new Error(`resource ledger invalid lease creation at line ${index + 1}`);
    }
    if (eventType === 'llm-proxy-call') {
      const nullableCount = (value: unknown) => value === null || (Number.isSafeInteger(value) && Number(value) >= 0);
      if (!validHost(String(row.host ?? '')) || !validGuardianText(row.seat) || !validGuardianText(row.purpose)
        || typeof row.model !== 'string' || !nullableCount(row.inputTokens) || !nullableCount(row.outputTokens)
        || !(row.costUsd === null || (typeof row.costUsd === 'number' && Number.isFinite(row.costUsd) && row.costUsd >= 0))
        || !['ok', 'error'].includes(String(row.status)) || !['subscription', 'reported', 'estimate', 'unknown'].includes(String(row.costBasis))
        || (row.pr !== undefined && (!Number.isSafeInteger(row.pr) || Number(row.pr) < 1)))
        throw new Error(`resource ledger invalid LLM proxy call at line ${index + 1}`);
    }
    if (eventType === 'lease-heartbeat') {
      if (!validGuardianText(row.id) || !validTimestamp(row.heartbeatAt)
        || (row.resources !== undefined && !validResources(row.resources)))
        throw new Error(`resource ledger invalid lease heartbeat at line ${index + 1}`);
    }
    if (eventType === 'lease-ended') {
      if (!validGuardianText(row.id) || !validGuardianText(row.reason) || !validGuardianText(row.stoppedBy))
        throw new Error(`resource ledger invalid lease end at line ${index + 1}`);
    }
    if (eventType === 'lease-reaped') {
      if (!validGuardianText(row.id) || !validTimestamp(row.expectedHeartbeatAt) || !validTimestamp(row.expectedExpiresAt)
        || !validTimestamp(row.observedAt) || !['expired-and-absent', 'machine-disappeared'].includes(String(row.reason)))
        throw new Error(`resource ledger invalid lease reap at line ${index + 1}`);
    }
    if (eventType === 'lease.requested') {
      if (!validGuardianText(row.requestId) || !validSlotLeaseRequest(row.request))
        throw new Error(`resource ledger invalid slot lease request at line ${index + 1}`);
    }
    if (eventType === 'lease.granted') {
      if (!validGuardianText(row.leaseId) || !validSlotLeaseKind(row.kind) || !validHost(String(row.host ?? ''))
        || !validGuardianText(row.runId) || !validGuardianText(row.consumer) || !validTimestamp(row.expiresAt)
        || (row.policyVersion !== undefined && !validGuardianText(row.policyVersion)))
        throw new Error(`resource ledger invalid slot lease grant at line ${index + 1}`);
    }
    if (eventType === 'lease.queued') {
      if (!validGuardianText(row.leaseId) || !validSlotLeaseKind(row.kind) || !validHost(String(row.host ?? ''))
        || !validGuardianText(row.runId) || !validGuardianText(row.consumer)
        || !Number.isSafeInteger(row.position) || Number(row.position) < 1
        || !Array.isArray(row.alternatives) || !row.alternatives.every(validGuardianText))
        throw new Error(`resource ledger invalid slot lease queue at line ${index + 1}`);
    }
    if (eventType === 'lease.denied') {
      if (!validGuardianText(row.leaseId) || !validGuardianText(row.requestId) || !validSlotLeaseKind(row.kind)
        || !validHost(String(row.host ?? '')) || !validGuardianText(row.runId) || !validGuardianText(row.consumer)
        || !validSlotLeaseReasonCode(row.reasonCode)
        || !Array.isArray(row.alternatives) || !row.alternatives.every(validGuardianText))
        throw new Error(`resource ledger invalid slot lease denial at line ${index + 1}`);
    }
    if (eventType === 'lease.released') {
      if (!validGuardianText(row.leaseId) || !validGuardianText(row.reason))
        throw new Error(`resource ledger invalid slot lease release at line ${index + 1}`);
    }
    if (eventType === 'lease.expired') {
      if (!validGuardianText(row.leaseId))
        throw new Error(`resource ledger invalid slot lease expiry at line ${index + 1}`);
    }
    if (eventType === 'lease.violation') {
      if (!validHost(String(row.host ?? '')) || !validGuardianText(row.detail)
        || (row.leaseId !== undefined && !validGuardianText(row.leaseId))
        || (row.runId !== undefined && !validGuardianText(row.runId))
        || (row.consumer !== undefined && !validGuardianText(row.consumer)))
        throw new Error(`resource ledger invalid slot lease violation at line ${index + 1}`);
    }
    if (eventType === 'pool-declared') {
      try { parseMachinePoolDeclarations({ pools: [row.pool] }); }
      catch { throw new Error(`resource ledger invalid pool declaration at line ${index + 1}`); }
    }
    if (eventType === 'pool-pod-receipt') {
      const receipt = row.receipt;
      if (!isRecord(receipt) || !validGuardianText(receipt.host) || !validGuardianText(receipt.podUid)
        || typeof receipt.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(receipt.digest)
        || !validGuardianText(receipt.runtime) || !validGuardianText(receipt.environment)
        || !validGuardianText(receipt.lastJob) || !Array.isArray(receipt.skillPacks)
        || !receipt.skillPacks.every(pack => isRecord(pack) && validGuardianText(pack.name) && validGuardianText(pack.version))
        || !isRecord(receipt.cleanupResult) || !['clean', 'unclean', 'unknown'].includes(String(receipt.cleanupResult.state))
        || !validGuardianText(receipt.cleanupResult.procedure) || !validGuardianText(receipt.cleanupResult.reason)
        || !validTimestamp(receipt.cleanupResult.verifiedAt))
        throw new Error(`resource ledger invalid Pod receipt at line ${index + 1}`);
    }
    if (eventType === 'guardian-host-lease') {
      const row = value as { at?: unknown; record?: Partial<GuardianHostLeaseRecord> };
      const request = row.record?.request;
      if (!validGuardianText(row.at) || !row.record || !validGuardianText(row.record.leaseId)
        || !['active', 'released', 'expired', 'denied'].includes(String(row.record.state))
        || !validGuardianRequest(request)
        || !validGuardianText(row.record.at)
        || (row.record.reason !== undefined && !validGuardianText(row.record.reason))
        || (row.record.alternatives !== undefined && (!Array.isArray(row.record.alternatives) || !row.record.alternatives.every(validGuardianText))))
        throw new Error(`resource ledger invalid Guardian host lease at line ${index + 1}`);
    }
    if (eventType === 'guardian-host-lease-conflict') {
      const row = value as Partial<GuardianHostLeaseConflictEvent>;
      if (!validGuardianText(row.at) || !validGuardianText(row.requestId) || !validGuardianText(row.existingLeaseId)
        || !validGuardianRequest(row.attemptedRequest))
        throw new Error(`resource ledger invalid Guardian host lease conflict at line ${index + 1}`);
    }
    if (eventType === 'guardian-host-lease-admitted') {
      const row = value as Partial<GuardianHostLeaseAdmittedEvent>;
      if (!validGuardianText(row.at) || !validGuardianText(row.leaseId) || !validGuardianText(row.host)
        || !validGuardianText(row.runId) || !validGuardianText(row.consumer))
        throw new Error(`resource ledger invalid Guardian host lease admission at line ${index + 1}`);
    }
    if (eventType === 'guardian-host-lease-admission-denied') {
      const row = value as Partial<GuardianHostLeaseAdmissionDeniedEvent>;
      if (!validGuardianText(row.at) || !validGuardianText(row.leaseId) || !validGuardianText(row.host)
        || !validGuardianText(row.runId) || !validGuardianText(row.consumer) || !validGuardianText(row.reason)
        || !Array.isArray(row.alternatives) || !row.alternatives.every(validGuardianText))
        throw new Error(`resource ledger invalid Guardian host lease admission denial at line ${index + 1}`);
    }
    if (eventType === 'host-readiness-heartbeat') {
      const heartbeat = row.heartbeat;
      const freshnessAt = isRecord(heartbeat) ? heartbeat.freshnessAt : undefined;
      // Readiness load-per-core may exceed 100%; memory and disk percentages stay within 0–100.
      const isPercent = (sample: unknown) => typeof sample === 'number' && Number.isFinite(sample) && sample >= 0 && sample <= 100;
      const isNonNegativeMetric = (sample: unknown) => typeof sample === 'number' && Number.isFinite(sample) && sample >= 0;
      const sample = isRecord(heartbeat) && isRecord(heartbeat.sample) ? heartbeat.sample : undefined;
      if (!isRecord(heartbeat) || !validHost(String(heartbeat.host ?? '')) || !validTimestamp(heartbeat.at)
        || (freshnessAt !== undefined && (typeof freshnessAt !== 'string' || !validTimestamp(freshnessAt)
          || Date.parse(freshnessAt) > Date.parse(String(heartbeat.at))))
        || heartbeat.at !== row.at || typeof heartbeat.sshAvailable !== 'boolean'
        || typeof heartbeat.maintenance !== 'boolean' || typeof heartbeat.gateProtected !== 'boolean'
        || !isRecord(heartbeat.tools) || !Object.entries(heartbeat.tools).every(([tool, available]) => validGuardianText(tool) && typeof available === 'boolean')
        || (heartbeat.sample !== undefined && (!sample
          || !isNonNegativeMetric(sample.loadPercent) || !isNonNegativeMetric(sample.load15Percent)
          || !isPercent(sample.memoryAvailablePercent) || !isPercent(sample.rootDiskUsedPercent)
          || !isPercent(sample.tmpDiskUsedPercent)
          || ['rootDiskFreeGb', 'tmpDiskFreeGb', 'load1', 'bunProcesses', 'bunRssMb'].some(key => sample[key] !== undefined
            && (!Number.isFinite(sample[key]) || Number(sample[key]) < 0)))))
        throw new Error(`resource ledger invalid host readiness heartbeat at line ${index + 1}`);
    }
    if (eventType === 'res-decision') {
      const decision = isRecord(row.row) ? row.row : undefined;
      if (!decision || !['guardian', 'res-tab'].includes(String(decision.source)) || !validGuardianText(decision.action)
        || !validHost(String(decision.host ?? '')) || !['allow', 'deny', 'ask'].includes(String(decision.decision))
        || !validGuardianText(decision.rule) || !validGuardianText(decision.policyVersion)
        || (decision.pairId !== undefined && !validGuardianText(decision.pairId))
        || (decision.ref !== undefined && !validGuardianText(decision.ref))
        || (decision.actor !== undefined && !validGuardianText(decision.actor)))
        throw new Error(`resource ledger invalid RES decision at line ${index + 1}`);
    }
    if (eventType === 'train-worker-policy') {
      const policy = row.policy;
      // Source: worker counts are nonnegative integers and CPU utilization is a percentage on the 0–100 scale.
      if (!isRecord(policy) || !Number.isSafeInteger(policy.minWorkers) || Number(policy.minWorkers) < 0
        || !Number.isSafeInteger(policy.maxWorkers) || Number(policy.maxWorkers) < Number(policy.minWorkers)
        || !Number.isFinite(policy.scaleDownCpuPercent) || Number(policy.scaleDownCpuPercent) < 0 || Number(policy.scaleDownCpuPercent) > 100
        || !Number.isFinite(policy.scaleUpCpuPercent) || Number(policy.scaleUpCpuPercent) < 0 || Number(policy.scaleUpCpuPercent) > 100
        || Number(policy.scaleUpCpuPercent) >= Number(policy.scaleDownCpuPercent)
        || !Number.isSafeInteger(policy.gateReserveWorkers) || Number(policy.gateReserveWorkers) < 0)
        throw new Error(`resource ledger invalid train worker policy at line ${index + 1}`);
    }
    if (eventType === 'slot-capacity-policy') {
      const policyRow = row.policy;
      // Source: JUD-2 SEC-FU 필수 2ⓐ — kind·host 실물, capacity 는 0 이상 안전 정수, 작성자는 RES 만.
      if (row.writer !== 'RES' || !isRecord(policyRow) || !validSlotLeaseKind(policyRow.kind)
        || !validHost(String(policyRow.host ?? '')) || !Number.isSafeInteger(policyRow.capacity) || Number(policyRow.capacity) < 0)
        throw new Error(`resource ledger invalid slot capacity policy at line ${index + 1}`);
    }
    if ((WORLD_LEDGER_EVENT_TYPES as readonly string[]).includes(eventType) && !validWorldLedgerEvent(row))
      throw new Error(`resource ledger invalid world event at line ${index + 1}`);
    if ((LLM_POLICY_EVENT_TYPES as readonly string[]).includes(eventType) && !validLlmPolicyEvent(row))
      throw new Error(`resource ledger invalid LLM policy event at line ${index + 1}`);
    if ((ALLOC_LEDGER_EVENT_TYPES as readonly string[]).includes(eventType) && !validAllocLedgerEvent(row))
      throw new Error(`resource ledger invalid alloc event at line ${index + 1}`);
    if ((RESOURCE_OBSERVATION_EVENT_TYPES as readonly string[]).includes(eventType) && !validResourceObservationEvent(row)) {
      if (!skipNewerObservations) throw new Error(`resource ledger invalid resource observation at line ${index + 1}`);
      unknownCounts.set(eventType, (unknownCounts.get(eventType) ?? 0) + 1);
      continue;
    }
    if ((HAND_LEDGER_EVENT_TYPES as readonly string[]).includes(eventType) && !validHandLedgerEvent(row))
      throw new Error(`resource ledger invalid hand event at line ${index + 1}`);
    if (eventType === 'guardian-cost-snapshot' && !validGuardianCostSnapshot(row.snapshot))
      throw new Error(`resource ledger invalid Guardian cost snapshot at line ${index + 1}`);
    events.push(value as ResourceLedgerEvent);
  }
  return { events, unknownEvents: [...unknownCounts].map(([eventType, count]) => ({ eventType, count })) };
}

function logUnknownResourceLedgerEvents(unknownEvents: readonly UnknownResourceLedgerEventObservation[]): void {
  if (unknownEvents.length === 0) return;
  debug.log('resource-ledger', 'unknown-events-skipped', {
    total: unknownEvents.reduce((sum, observation) => sum + observation.count, 0),
    eventTypes: unknownEvents.map(({ eventType, count }) => ({ eventTypeJson: JSON.stringify(eventType), count })),
  }, { level: 'warn' });
}

/** Latest durable Guardian decision per host lease request. */
export function guardianHostLeaseRecords(events: readonly ResourceLedgerEvent[]): GuardianHostLeaseRecord[] {
  const records = new Map<string, GuardianHostLeaseRecord>();
  for (const event of events) if (event.event === 'guardian-host-lease') records.set(event.record.request.requestId, event.record);
  return [...records.values()];
}

const validGuardianText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const validGuardianCostSnapshot = (value: unknown): value is GuardianCostSnapshot => isRecord(value)
  && Object.keys(value).length === 6
  && typeof value.measurementId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.measurementId)
  && typeof value.provider === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.provider)
  && typeof value.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value.month)
  && Number.isSafeInteger(value.spentKrw) && Number(value.spentKrw) >= 0
  && typeof value.measuredAt === 'string' && validTimestamp(value.measuredAt)
  && value.month <= new Date(Date.parse(value.measuredAt)).toISOString().slice(0, 7)
  && typeof value.evidenceRef === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/:#-]{0,255}$/.test(value.evidenceRef);

/** Missing or stale provider reports stay unknown; estimates are never silently counted as measured KRW. */
export function guardianMonthlyCost(events: readonly ResourceLedgerEvent[], month: string, providers: readonly string[],
  now = new Date(), maxAgeMs = 24 * 60 * 60 * 1000) { // Source: #35378
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || providers.length === 0 || new Set(providers).size !== providers.length ||
    providers.some(provider => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(provider)) ||
    !Number.isFinite(now.getTime()) || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0)
    throw new Error('invalid Guardian cost query');
  const latest = new Map<string, GuardianCostSnapshot>();
  const measurementIds = new Map<string, GuardianCostSnapshot>();
  for (const event of events) if (event.event === 'guardian-cost-snapshot') {
    if (!validGuardianCostSnapshot(event.snapshot)) throw new Error('invalid Guardian cost snapshot in query');
    const existing = measurementIds.get(event.snapshot.measurementId);
    if (existing && (['measurementId', 'provider', 'month', 'spentKrw', 'measuredAt', 'evidenceRef'] as const)
      .some(key => existing[key] !== event.snapshot[key])) throw new Error('Guardian cost measurement ID conflict');
    measurementIds.set(event.snapshot.measurementId, event.snapshot);
    if (event.snapshot.month !== month || !providers.includes(event.snapshot.provider)) continue;
    const prior = latest.get(event.snapshot.provider);
    // Equal timestamps resolve to the lexicographically larger measurement ID, independent of input order.
    if (!prior || Date.parse(event.snapshot.measuredAt) > Date.parse(prior.measuredAt) ||
      (event.snapshot.measuredAt === prior.measuredAt && event.snapshot.measurementId > prior.measurementId))
      latest.set(event.snapshot.provider, event.snapshot);
  }
  const missingProviders = providers.filter(provider => !latest.has(provider));
  const staleProviders = providers.filter(provider => {
    const snapshot = latest.get(provider);
    return snapshot && (Date.parse(snapshot.measuredAt) > now.getTime() || now.getTime() - Date.parse(snapshot.measuredAt) > maxAgeMs);
  });
  if (missingProviders.length || staleProviders.length)
    return { status: 'unknown' as const, totalKrw: null, missingProviders, staleProviders };
  const totalKrw = providers.reduce((sum, provider) => sum + latest.get(provider)!.spentKrw, 0);
  if (!Number.isSafeInteger(totalKrw)) throw new Error('Guardian monthly cost exceeds safe integer range');
  return { status: 'measured' as const, totalKrw,
    missingProviders: [], staleProviders: [] };
}

/** The adapter supplies provider evidence; this writer deduplicates IDs and preserves the raw report. */
export function recordGuardianCostSnapshot(snapshot: GuardianCostSnapshot, now = new Date(), path = resourceLedgerPath()): void {
  if (!validGuardianCostSnapshot(snapshot) || !Number.isFinite(now.getTime()) || Date.parse(snapshot.measuredAt) > now.getTime() ||
    snapshot.month > new Date(Date.parse(snapshot.measuredAt)).toISOString().slice(0, 7))
    throw new Error('invalid Guardian cost snapshot');
  withLedgerDecision(path, () => {
    const prior = decisionLedger(path).find((event): event is Extract<ResourceLedgerEvent, { event: 'guardian-cost-snapshot' }> =>
      event.event === 'guardian-cost-snapshot' &&
      event.snapshot.measurementId === snapshot.measurementId);
    if (prior) {
      if (Object.entries(snapshot).some(([key, value]) => prior.snapshot[key as keyof GuardianCostSnapshot] !== value))
        throw new Error('Guardian cost measurement ID conflict');
      return;
    }
    appendEvent({ event: 'guardian-cost-snapshot', at: now.toISOString(), snapshot }, path);
  });
}
/** Atomically persist the host-policy decision in the Nexus resource ledger before dispatch. */
export function requestGuardianHostLease(request: GuardianHostLeaseRequest, now = new Date(), path?: string): GuardianHostLeaseRecord {
  const target = path ?? resourceLedgerPath();
  if (![request.requestId, request.runId, request.requestedBy, request.consumer, request.purpose, request.host, request.priority].every(validGuardianText)
    || !Number.isFinite(Date.parse(request.expiresAt)) || Date.parse(request.expiresAt) <= now.getTime())
    throw new Error('invalid Guardian host lease request');
  let result!: GuardianHostLeaseRecord;
  withLedgerDecision(target, () => {
    const records = guardianHostLeaseRecords(decisionLedger(target));
    const prior = records.find(item => item.request.requestId === request.requestId);
    if (prior) {
      result = JSON.stringify(prior.request) === JSON.stringify(request) ? prior : {
        leaseId: `guardian:${request.requestId}`, request: { ...request }, state: 'denied', at: now.toISOString(),
        reason: 'request-id-conflict', alternatives: [],
      };
      if (result !== prior) appendEvent({ event: 'guardian-host-lease-conflict', at: result.at,
        requestId: request.requestId, existingLeaseId: prior.leaseId, attemptedRequest: { ...request } }, target);
      return;
    }
    for (const lease of records) if (lease.state === 'active' && Date.parse(lease.request.expiresAt) <= now.getTime()) {
      const expired = { ...lease, state: 'expired' as const, at: now.toISOString(), reason: 'lease-expired' };
      appendEvent({ event: 'guardian-host-lease', at: expired.at, record: expired }, target);
    }
    const policy = evaluateHostLeasePolicy(request);
    let reason = policy.reason;
    if (!reason && policy.exclusive && records.some(lease => lease.state === 'active' && Date.parse(lease.request.expiresAt) > now.getTime() && lease.request.host === request.host
      && (lease.request.consumer !== request.consumer || lease.request.runId !== request.runId))) reason = 'exclusive-lease-conflict';
    result = { leaseId: `guardian:${request.requestId}`, request: { ...request }, state: reason ? 'denied' : 'active',
      at: now.toISOString(), ...(reason ? { reason, alternatives: [...policy.alternatives] } : {}) };
    appendEvent({ event: 'guardian-host-lease', at: result.at, record: result }, target);
  });
  return result;
}

/** Admission is fail-closed: the durable lease must still be active and match all identity fields. */
export function admitGuardianHostLease(input: { leaseId: string; host: string; runId: string; consumer: string }, now = new Date(), path?: string): boolean {
  if (![input.leaseId, input.host, input.runId, input.consumer].every(validGuardianText))
    throw new Error('invalid Guardian host lease admission identity');
  const target = path ?? resourceLedgerPath();
  let admitted = false;
  withLedgerDecision(target, () => {
    const current = guardianHostLeaseRecords(decisionLedger(target)).find(record => record.leaseId === input.leaseId);
    if (current?.state === 'active' && Date.parse(current.request.expiresAt) > now.getTime() && current.request.host === input.host
      && current.request.runId === input.runId && current.request.consumer === input.consumer) {
      appendEvent({ event: 'guardian-host-lease-admitted', at: now.toISOString(), leaseId: current.leaseId,
        host: input.host, runId: input.runId, consumer: input.consumer }, target);
      admitted = true;
      return;
    }
    const expired = current?.state === 'active' && Date.parse(current.request.expiresAt) <= now.getTime();
    if (current && expired) {
      const record: GuardianHostLeaseRecord = { ...current, state: 'expired', at: now.toISOString(), reason: 'lease-expired' };
      appendEvent({ event: 'guardian-host-lease', at: record.at, record }, target);
    }
    const policy = evaluateHostLeasePolicy({ host: input.host, consumer: input.consumer, purpose: current?.request.purpose ?? '' });
    const reason = !current ? 'lease-not-found' : expired ? 'lease-expired'
      : current.state !== 'active' ? 'lease-not-active' : 'lease-owner-mismatch';
    appendEvent({ event: 'guardian-host-lease-admission-denied', at: now.toISOString(), leaseId: input.leaseId,
      host: input.host, runId: input.runId, consumer: input.consumer, reason,
      alternatives: policy.alternatives.length ? policy.alternatives : [...HOST_LEASE_ALTERNATIVE_HOSTS] }, target);
  });
  return admitted;
}

export function renewGuardianHostLease(leaseId: string, expiresAt: string, now = new Date(), path?: string): boolean {
  if (!leaseId.trim() || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now.getTime())
    throw new Error('Guardian host lease renewal requires a future expiry');
  const target = path ?? resourceLedgerPath();
  let renewed = false;
  withLedgerDecision(target, () => {
    const current = guardianHostLeaseRecords(decisionLedger(target)).find(record => record.leaseId === leaseId);
    if (!current || current.state !== 'active' || Date.parse(current.request.expiresAt) <= now.getTime()) return;
    const next: GuardianHostLeaseRecord = { ...current, request: { ...current.request, expiresAt }, at: now.toISOString() };
    delete next.reason;
    delete next.alternatives;
    appendEvent({ event: 'guardian-host-lease', at: next.at, record: next }, target);
    renewed = true;
  });
  return renewed;
}

export function endGuardianHostLease(leaseId: string, reason: string, now = new Date(), path?: string): boolean {
  if (!leaseId.trim() || !reason.trim()) throw new Error('Guardian host lease release requires leaseId and reason');
  const target = path ?? resourceLedgerPath();
  let ended = false;
  withLedgerDecision(target, () => {
    const current = guardianHostLeaseRecords(decisionLedger(target)).find(record => record.leaseId === leaseId);
    if (!current || current.state !== 'active') return;
    const released: GuardianHostLeaseRecord = { ...current, state: 'released', at: now.toISOString(), reason: reason.trim() };
    appendEvent({ event: 'guardian-host-lease', at: released.at, record: released }, target);
    ended = true;
  });
  return ended;
}

// --- P2-4: generalized slot-lease API (kinds per RFC §A2, request/grant contract per RFC §A12) ---

const slotLeaseId = (kind: SlotLeaseKind, requestId: string) => `slot:${kind}:${requestId}`;

/** Latest durable slot-lease state per leaseId, rebuilt from the append-only ledger. */
export function slotLeaseRecords(events: readonly ResourceLedgerEvent[]): SlotLeaseRecord[] {
  const records = new Map<string, SlotLeaseRecord>();
  for (const event of events) {
    if (event.event === 'lease.requested') {
      records.set(slotLeaseId(event.request.kind, event.requestId), {
        leaseId: slotLeaseId(event.request.kind, event.requestId),
        requestId: event.requestId, kind: event.request.kind, host: event.request.host,
        runId: event.request.runId, consumer: event.request.consumer, purpose: event.request.purpose,
        state: 'requested', requestedAt: event.at, lane: event.request.lane,
        priority: event.request.priority, requiredBy: event.request.requiredBy,
      });
    } else if (event.event === 'lease.granted') {
      const current = records.get(event.leaseId);
      if (current) records.set(event.leaseId, { ...current, state: 'active', expiresAt: event.expiresAt,
        ...(event.policyVersion ? { policyVersion: event.policyVersion } : {}) });
    } else if (event.event === 'lease.queued') {
      const current = records.get(event.leaseId);
      if (current) records.set(event.leaseId, { ...current, state: 'queued', position: event.position,
        alternatives: [...event.alternatives] });
    } else if (event.event === 'lease.denied') {
      const current = records.get(slotLeaseId(event.kind, event.requestId));
      if (current) records.set(current.leaseId, { ...current, state: 'denied', reasonCode: event.reasonCode,
        alternatives: [...event.alternatives] });
    } else if (event.event === 'lease.released' || event.event === 'lease.expired') {
      const current = records.get(event.leaseId);
      if (current) records.set(event.leaseId, { ...current,
        state: event.event === 'lease.released' ? 'released' : 'expired' });
    }
  }
  return [...records.values()];
}

/** Slot-capacity policy row recorded by RES into the append-only ledger; the ledger only consumes it. */
export interface SlotCapacityPolicyRow {
  kind: SlotLeaseKind;
  host: string;
  capacity: number;
  version?: string;
}

/** Record one RES-authored slot-capacity policy row (RES owns the value; grant-time provenance verifies it). */
export function recordSlotCapacityPolicy(policy: SlotCapacityPolicyRow, now = new Date(), path = resourceLedgerPath()): void {
  if (!(SLOT_LEASE_KINDS as readonly string[]).includes(policy.kind) || !validHost(policy.host)
    || !Number.isSafeInteger(policy.capacity) || policy.capacity < 0)
    throw new Error('slot capacity policy requires kind, host, and a nonnegative integer capacity');
  const event: ResourceLedgerEvent = { event: 'slot-capacity-policy', at: now.toISOString(), writer: 'RES', policy };
  parseResourceLedgerEvents(`${JSON.stringify(event)}\n`);
  withLedgerLock(path, () => appendEvent(event, path));
}

/**
 * TEST-RUN-DESK-TICK-TIMEOUT (OP 12-15 05:2x): the latest RES-authored slot-capacity row per kind → host, one forward pass per
 * events array. The old lookup copied ⊕ reversed the whole ledger per host (`[...events].reverse().find`) — on the 150 MB HQ
 * ledger (~375k rows) a desk pass did it for every lane host of every lane (liveLaneHosts capOf ≈ 3 s of a 11 s pass under load)
 * and the desk tick died at its 120 s cap every pass from 05:01. The index is memoized only for a frozen array (the shared
 * reader's snapshot · a grown file = a new array); a mutable array is folded per lookup, so a stale cap is never read.
 */
type SlotCapacityIndex = Map<SlotLeaseKind, Map<string, SlotCapacityPolicyRow>>;
// r2 (#46536): only a frozen array is memoized — the shared reader's snapshot (readResourceLedgerShared freezes it · a grown file
// yields a new frozen array). A mutable array (readResourceLedger · a caller's own) can be pushed to or have a row replaced in place
// at the same length, so it is folded again on every lookup — one pass, never a stale cap.
const slotCapacityIndexes = new WeakMap<readonly ResourceLedgerEvent[], SlotCapacityIndex>();
export function slotCapacityPolicyIndex(events: readonly ResourceLedgerEvent[]): SlotCapacityIndex {
  events = overlayBases.get(events) ?? events;
  // GATE-DESK-TICK-SUBTHREAD-TIMEOUT: the memo is read first (only immutable arrays are ever stored) — the immutability check runs on
  // a miss only. A grown shared snapshot already carries the index of the one it grew from plus its new rows (readResourceLedgerShared).
  const cached = slotCapacityIndexes.get(events);
  if (cached) return cached;
  const index = foldSlotCapacity(new Map(), events);
  if (isLedgerSnapshot(events)) slotCapacityIndexes.set(events, index);
  return index;
}

/** A new index: `base` (left as it is) plus the policy rows of `rows`. */
function foldSlotCapacity(base: SlotCapacityIndex, rows: readonly ResourceLedgerEvent[]): SlotCapacityIndex {
  const index: SlotCapacityIndex = new Map([...base].map(([kind, byHost]) => [kind, new Map(byHost)] as const));
  for (const event of rows) {
    if (event.event !== 'slot-capacity-policy' || event.writer !== 'RES') continue;
    let byHost = index.get(event.policy.kind);
    if (!byHost) index.set(event.policy.kind, byHost = new Map());
    byHost.set(event.policy.host, event.policy); // a later row replaces an earlier one = the latest wins
  }
  return index;
}

/** Latest RES-authored slot-capacity policy row for a kind+host; rows by any other writer are never trusted. */
export function latestSlotCapacityPolicy(events: readonly ResourceLedgerEvent[], kind: SlotLeaseKind, host: string): SlotCapacityPolicyRow | undefined {
  return slotCapacityPolicyIndex(events).get(kind)?.get(host);
}

/**
 * Generalized reserve→grant entry point for all slot-lease kinds (RFC §A12).
 * Fail-closed: unreadable ledger, missing environment evidence, or a missing policy
 * deny new admission instead of proceeding implicitly.
 */
export function requestSlotLease(request: SlotLeaseRequest, options: { now?: Date; path?: string; policy?: SlotLeasePolicy } = {}): SlotLeaseDecision {
  const now = options.now ?? new Date();
  const target = options.path ?? resourceLedgerPath();
  const failClosed: SlotLeaseDecision = { status: 'denied', reasonCode: 'ledger-unavailable', alternatives: [] };
  if (!validSlotLeaseRequest(request)) return { status: 'denied', reasonCode: 'invalid-request', alternatives: [] };
  let decision: SlotLeaseDecision | undefined;
  try {
    withLedgerDecision(target, () => {
      let records: SlotLeaseRecord[];
      let events: ResourceLedgerEvent[];
      try { events = decisionLedger(target); records = slotLeaseRecords(events); }
      catch { decision = failClosed; return; }
      const leaseId = slotLeaseId(request.kind, request.requestId);
      // Lazily expire stale active leases so capacity reflects reality (§A12: no implicit extension).
      for (const record of records) if (record.state === 'active' && record.expiresAt !== undefined
        && Date.parse(record.expiresAt) <= now.getTime()) {
        appendEvent({ event: 'lease.expired', at: now.toISOString(), leaseId: record.leaseId }, target);
        record.state = 'expired';
      }
      const prior = records.find(record => record.leaseId === leaseId);
      // Replay identity guard (JUD-2 SEC-FU 필수 2ⓑ): only a re-request with host·runId·consumer all equal replays a standing decision.
      if (prior && prior.state !== 'requested'
        && (prior.host !== request.host || prior.runId !== request.runId || prior.consumer !== request.consumer)) {
        appendEvent({ event: 'lease.violation', at: now.toISOString(), host: request.host,
          detail: `slot lease re-request owner mismatch: leaseId=${leaseId} expected host=${prior.host} runId=${prior.runId} consumer=${prior.consumer}`,
          leaseId, runId: request.runId, consumer: request.consumer }, target);
        decision = { status: 'denied', reasonCode: 'request-owner-mismatch', alternatives: [] };
        return;
      }
      if (prior?.state === 'active' && prior.expiresAt) {
        decision = { status: 'granted', leaseId, expiresAt: prior.expiresAt,
          ...(prior.policyVersion ? { policyVersion: prior.policyVersion } : {}) };
        return;
      }
      if (prior?.state === 'queued') {
        decision = { status: 'queued', position: prior.position ?? 1, alternatives: prior.alternatives ?? [] };
        return;
      }
      const alternatives = HOST_LEASE_ALTERNATIVE_HOSTS.filter(host => host !== request.host);
      appendEvent({ event: 'lease.requested', at: now.toISOString(), requestId: request.requestId, request }, target);
      // Environment contract first (§A-L): stale image, missing namespace, no provider — then capacity policy.
      const env = request.env;
      const policyInput = options.policy;
      let denial: SlotLeaseDeniedReasonCode | undefined = env?.imageFresh !== true ? 'env-image-stale'
        : typeof env?.namespace !== 'string' || !env.namespace.trim() ? 'env-namespace'
        : !(typeof env?.providersAvailable === 'number' && Number.isFinite(env.providersAvailable) && env.providersAvailable >= 1) ? 'env-no-provider'
        : !policyInput ? 'capacity-unknown'
        : !Number.isSafeInteger(policyInput.capacity) || policyInput.capacity < 0 ? 'capacity-invalid'
        : undefined;
      // Policy provenance (JUD-2 SEC-FU 필수 2ⓐ): trust only RES-authored ledger rows — writer identity and value equality with the latest row.
      if (!denial) {
        const ledgerPolicy = latestSlotCapacityPolicy(events, request.kind, request.host);
        if (policyInput!.writtenBy !== 'RES' || !ledgerPolicy || ledgerPolicy.capacity !== policyInput!.capacity
          || (ledgerPolicy.version ?? undefined) !== (policyInput!.version ?? undefined)) denial = 'policy-untrusted';
      }
      if (denial) {
        const denialAlternatives = denial === 'capacity-unknown' || denial === 'capacity-invalid' || denial === 'policy-untrusted' ? [...alternatives] : [];
        appendEvent({ event: 'lease.denied', at: now.toISOString(), leaseId, requestId: request.requestId, kind: request.kind,
          host: request.host, runId: request.runId, consumer: request.consumer, reasonCode: denial,
          alternatives: denialAlternatives }, target);
        decision = { status: 'denied', reasonCode: denial, alternatives: denialAlternatives };
        return;
      }
      const policy = options.policy!;
      const activeCount = records.filter(record => record.state === 'active'
        && record.kind === request.kind && record.host === request.host).length;
      let admissionCapacity = policy.capacity;
      if (request.kind === 'host') {
        const reserve = require('../kit/stage-slots/test-reserve.js') as typeof import('../kit/stage-slots/test-reserve.js');
        if (reserve.handPurpose(request.purpose)) {
          const facts = (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).resourceFacts({ now });
          const roles = facts.hosts.find(h => h.host === request.host)?.roles ?? [];
          admissionCapacity -= reserve.reservedTestSlots(roles, policy.capacity, reserve.testReserveShare());
        }
      }
      if (activeCount >= admissionCapacity) {
        // Full capacity queues with position and alternative hosts; never over-allocate.
        const position = records.filter(record => record.state === 'queued'
          && record.kind === request.kind && record.host === request.host).length + 1;
        appendEvent({ event: 'lease.queued', at: now.toISOString(), leaseId, kind: request.kind, host: request.host,
          runId: request.runId, consumer: request.consumer, position, alternatives: [...alternatives] }, target);
        decision = { status: 'queued', position, alternatives: [...alternatives] };
        return;
      }
      const expiresAt = new Date(now.getTime() + request.ttlMs).toISOString();
      appendEvent({ event: 'lease.granted', at: now.toISOString(), leaseId, kind: request.kind, host: request.host,
        runId: request.runId, consumer: request.consumer, expiresAt,
        ...(policy.version ? { policyVersion: policy.version } : {}) }, target);
      decision = { status: 'granted', leaseId, expiresAt,
        ...(policy.version ? { policyVersion: policy.version } : {}) };
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('resource ledger')) return failClosed;
    throw error;
  }
  return decision ?? failClosed;
}

/** Idempotent release; mirrors the endGuardianHostLease contract (reason required, second call is a no-op). */
export function releaseSlotLease(leaseId: string, reason: string, now = new Date(), path?: string): boolean {
  if (!leaseId.trim() || !reason.trim()) throw new Error('slot lease release requires leaseId and reason');
  const target = path ?? resourceLedgerPath();
  let released = false;
  withLedgerDecision(target, () => {
    const current = slotLeaseRecords(decisionLedger(target)).find(record => record.leaseId === leaseId);
    if (!current || current.state !== 'active') return;
    appendEvent({ event: 'lease.released', at: now.toISOString(), leaseId, reason: reason.trim() }, target);
    released = true;
  });
  return released;
}

/** Append the final lease.expired only if the observed lease version is still current under the ledger lock (CAS). */
export function reapSlotLeaseIfCurrent(input: { leaseId: string; expectedExpiresAt: string; observedAtMs: number }, path?: string): boolean {
  if (!input.leaseId.trim() || !Number.isFinite(Date.parse(input.expectedExpiresAt))
    || !Number.isSafeInteger(input.observedAtMs)) return false;
  const target = path ?? resourceLedgerPath();
  let reaped = false;
  withLedgerDecision(target, () => {
    const current = slotLeaseRecords(decisionLedger(target)).find(record => record.leaseId === input.leaseId);
    if (!current || current.state !== 'active' || current.expiresAt !== input.expectedExpiresAt
      || input.observedAtMs < Date.parse(current.expiresAt ?? '')) return;
    appendEvent({ event: 'lease.expired', at: new Date(input.observedAtMs).toISOString(), leaseId: current.leaseId }, target);
    reaped = true;
  });
  return reaped;
}

/** Record an observed §A12 lease violation (e.g. a launch without a grant) in the shared ledger. */
export function recordSlotLeaseViolation(input: { host: string; detail: string; leaseId?: string; runId?: string; consumer?: string }, now = new Date(), path?: string): void {
  if (!validHost(input.host) || !input.detail.trim()
    || (input.leaseId !== undefined && !validGuardianText(input.leaseId))
    || (input.runId !== undefined && !validGuardianText(input.runId))
    || (input.consumer !== undefined && !validGuardianText(input.consumer)))
    throw new Error('invalid slot lease violation report');
  const target = path ?? resourceLedgerPath();
  withLedgerLock(target, () => appendEvent({ event: 'lease.violation', at: now.toISOString(), host: input.host,
    detail: input.detail.trim(), ...(input.leaseId ? { leaseId: input.leaseId } : {}),
    ...(input.runId ? { runId: input.runId } : {}),
    ...(input.consumer ? { consumer: input.consumer } : {}) }, target));
}

export function activeResourceLeases(events: readonly ResourceLedgerEvent[]): ResourceLease[] {
  const leases = new Map<string, ResourceLease>();
  for (const event of events) {
    if (event.event === 'lease-created') leases.set(event.lease.id, event.lease);
    else if (event.event === 'lease-heartbeat') {
      const current = leases.get(event.id);
      if (current && !current.endedAt) leases.set(event.id, { ...current, heartbeatAt: event.heartbeatAt,
        ...(event.resources ? { resources: event.resources } : {}) });
    } else if (event.event === 'lease-ended' || event.event === 'lease-reaped') {
      const current = leases.get(event.id);
      if (current && !current.endedAt) leases.set(event.id, { ...current, endedAt: event.at,
        endReason: event.event === 'lease-reaped' ? event.reason : event.reason,
        stoppedBy: event.event === 'lease-reaped' ? 'guardian-reconcile' : event.stoppedBy });
    }
  }
  return [...leases.values()].filter(lease => !lease.endedAt);
}



/** Latest authoritative machine-pool declarations from the Nexus resource ledger. */
export function activeResourcePools(events: readonly ResourceLedgerEvent[]): MachinePoolDeclaration[] {
  const pools = new Map<string, MachinePoolDeclaration>();
  for (const event of events) if (event.event === 'pool-declared') {
    const pool = parseMachinePoolDeclarations({ pools: [event.pool] })[0]!;
    pools.set(pool.purpose + '/' + pool.fanoutGroupId, pool);
  }
  return [...pools.values()];
}

/** Machine-scoped read view shared by the Nexus route and simulator. */
export function resourcePoolsForMachine(events: readonly ResourceLedgerEvent[], machine: string): MachinePoolDeclaration[] {
  return activeResourcePools(events).filter(pool => pool.members.some(member => member.host === machine));
}

/** Most recent per-Pod image/runtime/environment/job/cleanup identity from the Nexus resource ledger. */
export function latestWarmPoolPodReceipts(events: readonly ResourceLedgerEvent[]): WarmPoolPodReceipt[] {
  const receipts = new Map<string, WarmPoolPodReceipt>();
  for (const event of events) if (event.event === 'pool-pod-receipt')
    receipts.set(event.receipt.host + '/' + event.receipt.podUid, event.receipt);
  return [...receipts.values()];
}

/** Append a structured per-Pod receipt; cleanup state is explicit and cannot be inferred from a missing field. */
export function recordWarmPoolPodReceipt(receipt: WarmPoolPodReceipt, now = new Date(), path?: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(receipt.host) || !receipt.podUid.trim()
    || !/^sha256:[a-f0-9]{64}$/.test(receipt.digest) || !receipt.runtime.trim() || !receipt.environment.trim()
    || !receipt.lastJob.trim() || !receipt.cleanupResult.procedure.trim() || !receipt.cleanupResult.reason.trim()
    || !Number.isFinite(Date.parse(receipt.cleanupResult.verifiedAt))
    || !['clean', 'unclean', 'unknown'].includes(receipt.cleanupResult.state))
    throw new Error('invalid warm-pool Pod receipt');
  const target = path ?? resourceLedgerPath();
  withLedgerLock(target, () => appendEvent({ event: 'pool-pod-receipt', at: now.toISOString(), receipt }, target));
}

/** Append a validated pool declaration to the shared resource ledger (Nexus owns this file). */
export function declareResourcePool(pool: MachinePoolDeclaration, now = new Date(), path?: string): boolean {
  const validated = parseMachinePoolDeclarations({ pools: [pool] })[0]!;
  const target = path ?? resourceLedgerPath();
  let created = false;
  withLedgerDecision(target, () => {
    const current = activeResourcePools(decisionLedger(target)).find(row => row.purpose === validated.purpose
      && row.fanoutGroupId === validated.fanoutGroupId);
    if (current) {
      if (JSON.stringify(current) !== JSON.stringify(validated)) throw new Error('conflicting resource pool declaration');
      return;
    }
    appendEvent({ event: 'pool-declared', at: now.toISOString(), pool: validated }, target);
    created = true;
  });
  return created;
}

/** Replace one declaration with a compare-and-swap against the exact previous value. */
export function replaceResourcePool(pool: MachinePoolDeclaration, expectedPool: MachinePoolDeclaration,
  now = new Date(), path?: string): boolean {
  const replacement = parseMachinePoolDeclarations({ pools: [pool] })[0]!;
  const expected = parseMachinePoolDeclarations({ pools: [expectedPool] })[0]!;
  if (replacement.purpose !== expected.purpose || replacement.fanoutGroupId !== expected.fanoutGroupId)
    throw new Error('resource pool replacement identity mismatch');
  const target = path ?? resourceLedgerPath();
  let replaced = false;
  withLedgerDecision(target, () => {
    const events = decisionLedger(target);
    const current = activeResourcePools(events).find(row => row.purpose === replacement.purpose
      && row.fanoutGroupId === replacement.fanoutGroupId);
    if (!current) throw new Error('resource pool replacement target missing');
    if (JSON.stringify(current) === JSON.stringify(replacement)) {
      const declarations = events.filter((row): row is Extract<ResourceLedgerEvent, { event: 'pool-declared' }> => row.event === 'pool-declared'
        && row.pool.purpose === replacement.purpose && row.pool.fanoutGroupId === replacement.fanoutGroupId);
      if (declarations.length > 1 && JSON.stringify(declarations.at(-2)!.pool) === JSON.stringify(expected)) return;
      throw new Error('resource pool replacement stale');
    }
    if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('resource pool replacement stale');
    appendEvent({ event: 'pool-declared', at: now.toISOString(), pool: replacement }, target);
    replaced = true;
  });
  return replaced;
}

/** Reassign active pool declarations when an HQ host is promoted; append-only history stays auditable. */
export function reassignResourcePools(fromHost: string, toHost: string, now = new Date(), path?: string): number {
  if (!validHost(fromHost) || !validHost(toHost) || fromHost === toHost) throw new Error('invalid resource pool host reassignment');
  const target = path ?? resourceLedgerPath();
  let updated = 0;
  withLedgerDecision(target, () => {
    const pools = activeResourcePools(decisionLedger(target));
    for (const pool of pools) {
      if (!pool.members.some(member => member.host === fromHost)) continue;
      const reassigned = parseMachinePoolDeclarations({ pools: [{ ...pool,
        members: pool.members.map(member => member.host === fromHost ? { ...member, host: toHost } : member) }] })[0]!;
      appendEvent({ event: 'pool-declared', at: now.toISOString(), pool: reassigned }, target);
      updated++;
    }
  });
  return updated;
}

/** RESOURCE-LEDGER-COMPACT: the one ledger lock for a writer outside this module (the compactor's tail copy ⊕ rename). */
export function withResourceLedgerLock(path: string, action: () => void): void { withLedgerLock(path, action); }

function withLedgerLock(path: string, action: () => void): void {
  const dir = dirname(path);
  if (refuseProductionLedgerWriteInTest(dir, 'resource-ledger')) return;
  mkdirSync(dir, { recursive: true });
  const release = acquireLockSync(`${path}.lock`, { staleMs: 30_000, breakDeadHolder: true });
  try { action(); } finally { release(); }
}

/** LEDGER-LOCK-HELD-ONLY-FOR-TAIL (12-23: the lock wait is ~6 s; a read of the whole 116 MB ledger inside the lock held it up to
 *  10 s and a new server's enrollment failed on it). A read-decide-append door parses the ledger before it takes the lock; inside
 *  it reads only the lines appended since, so the decision still sees every earlier writer. The events are frozen and shared: a copy
 *  for each write took 1.7 s and 1.3 GB (12-23, 221,731 rows, 14 doors). */
function withLedgerDecision(path: string, action: () => void): void {
  try { readResourceLedgerShared(path); } catch { /* the read inside the lock reports it to the caller */ }
  withLedgerLock(path, action);
}
/** The ledger inside the lock. A cut-off last line refuses the write, as a whole parse always did: the next row would be glued to it.
 *  A complete last line without its newline gets one first, for the same reason. */
function decisionLedger(path: string): ResourceLedgerEvent[] {
  const events = readResourceLedgerShared(path);
  // A file whose very first line is cut off reads as nothing at all: compare with its real size, not with having read something.
  const read = tailCache.get(path)?.size ?? 0;
  if (!existsSync(path)) return events as ResourceLedgerEvent[];
  const fd = openSync(path, 'r');
  let size = 0, last = 0x0a;
  try { size = fstatSync(fd).size; if (size > 0) last = readSlice(fd, size - 1, 1)[0] ?? 0; } finally { closeSync(fd); }
  if (size > read) throw new Error(`resource ledger: incomplete last line (${size - read} bytes)`);
  if (last !== 0x0a) appendFileSync(path, '\n', { encoding: 'utf8', flag: 'a' });
  return events as ResourceLedgerEvent[];
}
function appendEvent(event: ResourceLedgerEvent, path: string): void {
  appendFileSync(path, `${JSON.stringify(event)}\n`, { encoding: 'utf8', flag: 'a' });
}

/** Append a validated lifecycle observation to this ledger, refusing test-to-production writes. */
export function recordCloudLifecycleEvent(event: Extract<ResourceLedgerEvent, { event: 'cloud-lifecycle' }>, path = resourceLedgerPath()): void {
  // Validate before writing, so a malformed event cannot poison subsequent reads.
  parseResourceLedgerEvents(JSON.stringify(event));
  if (refuseProductionLedgerWriteInTest(dirname(path), 'resource-ledger')) throw new Error('cloud lifecycle: production ledger refused in test');
  withLedgerLock(path, () => appendEvent(event, path));
}

/** Appends world rows, or holds them back (`hold`) when they only carry new measurements. Under the ledger lock; `ledger` is read only when needed. */
function appendWorldBatch(path: string, rows: readonly WorldLedgerEvent[], ledger: () => readonly ResourceLedgerEvent[], hold: boolean): WorldLedgerEvent[] {
  let held = readHeldRows(path);
  const heldBefore = held.length;
  const ids = new Set(rows.flatMap(row => (row.event === 'world-actor' ? [row.actor.id] : [])));
  if (!hold && !held.some(row => ids.has(row.actor.id))) {
    appendFileSync(path, rows.map(row => `${JSON.stringify(row)}\n`).join(''), { encoding: 'utf8', flag: 'a' });
    return [...rows];
  }
  // Only the actors of this batch are folded: their fields are all that is compared and removed below.
  const ofBatch = (event: ResourceLedgerEvent): boolean => event.event.startsWith('world-') && (event.event !== 'world-actor' || ids.has(event.actor.id));
  const current = ledger();
  const appended: WorldLedgerEvent[] = [];
  let base: readonly ResourceLedgerEvent[] | null = null;
  let view = emptyWorldFold();
  foldWorldInto(view, current.filter(ofBatch));
  for (const row of rows) {
    if (row.event !== 'world-actor') { appended.push(row); foldWorldInto(view, [row]); continue; }
    const previous = view.m.get(row.actor.id);
    const canHold = hold && isMeasurementOnly(row, previous) && (!previous || Date.parse(row.at) >= Date.parse(previous.updatedAt));
    if (canHold) {
      const prior = held.find(item => item.actor.id === row.actor.id && item.by === row.by);
      const effective = effectiveHeldRow(row, previous!);
      held = held.filter(item => item !== prior).map(item => maskHeldRow(item, effective));
      const merged = prior ? { ...effective, actor: { ...prior.actor, ...effective.actor, ...(prior.actor.mode === 'owner' && effective.actor.mode === 'discover' ? { mode: 'owner' as const, kind: prior.actor.kind } : {}), meta: { ...prior.actor.meta, ...effective.actor.meta } } } : effective;
      held.push(markHeldRow(merged));
    } else {
      const effective = previous ? effectiveHeldRow(row, previous) : row;
      held = held.map(item => maskHeldRow(item, effective));
      appended.push(row);
    }
    if (previous && Date.parse(row.at) < Date.parse(previous.updatedAt)) {
      view = emptyWorldFold();
      base ??= (overlayBases.get(current) ?? current).filter(ofBatch);
      foldWorldInto(view, [...base, ...appended, ...held.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at))]);
    } else {
      foldWorldInto(view, [row]);
    }
  }
  if (appended.length) appendFileSync(path, appended.map(row => `${JSON.stringify(row)}\n`).join(''), { encoding: 'utf8', flag: 'a' });
  if (held.length || heldBefore) writeHeldRows(path, held);
  return appended;
}

/** WORLD-REGISTRY — append world events (validated first) under one ledger lock. */
export function recordWorldEvents(events: readonly WorldLedgerEvent[], path = resourceLedgerPath()): void {
  if (events.length === 0) return;
  const lines = events.map(event => JSON.stringify(event)).join('\n') + '\n';
  parseResourceLedgerEvents(lines);
  withLedgerLock(path, () => { appendWorldBatch(path, events, () => readResourceLedgerShared(path), false); });
}

/** RES-LEDGER-ONE-READ — append a batch of resource observations (all validated first, one ledger lock; none on a bad row). */
export function recordResourceObservations(events: readonly ResourceObservationEvent[], path = resourceLedgerPath()): void {
  if (events.length === 0) return;
  const lines = events.map(event => JSON.stringify(event)).join('\n') + '\n';
  parseResourceLedgerEvents(lines);
  withLedgerLock(path, () => appendFileSync(path, lines, { encoding: 'utf8', flag: 'a' }));
}

/** HAND-LEDGER — append validated hand execution / effect outbox rows to the world ledger under its lock. */
export function recordHandLedgerEvents(events: readonly HandLedgerEvent[], path = resourceLedgerPath()): void {
  if (events.length === 0) return;
  const lines = events.map(event => JSON.stringify(event)).join('\n') + '\n';
  parseResourceLedgerEvents(lines);
  withLedgerLock(path, () => appendFileSync(path, lines, { encoding: 'utf8', flag: 'a' }));
}
/** LLM-ACCOUNT-POLICY — append one override / guardian state fact (validated first) under the ledger lock. */
export function recordLlmPolicyEvent(event: LlmPolicyLedgerEvent, path = resourceLedgerPath()): void {
  const line = `${JSON.stringify(event)}\n`;
  parseResourceLedgerEvents(line);
  withLedgerDecision(path, () => {
    // Check the tail under the same lock as the append, including for sets and state facts.
    const ledger = decisionLedger(path);
    // A clear names an existing override and ranks at or above its setter — checked on every append path.
    if (event.event === 'llm-override' && event.op === 'clear') {
      const target = [...ledger].reverse()
        .find((e): e is Extract<LlmPolicyLedgerEvent, { op: 'set' }> => e.event === 'llm-override' && (e as { op?: string }).op === 'set' && (e as { id?: string }).id === event.id);
      if (!target) throw new Error(`llm-override clear: no override ${event.id}`);
      if (OVERRIDE_RANK[event.by] < OVERRIDE_RANK[target.by]) throw new Error(`llm-override clear: ${event.by} cannot clear a ${target.by} override (${event.id})`);
    }
    appendFileSync(path, line, { encoding: 'utf8', flag: 'a' });
  });
}

/** SPEND-METER-APPEND-ONLY — append settled alloc rows (validated first) under the ledger lock WITHOUT reading the ledger.
 *  For rows whose id is fresh (random) there is nothing to decide against: 12-06 the ledger was 132 MB / 378k rows and every
 *  LLM call's spend record read ⊕ folded all of it inside the ONE lock (≈4 s each · ~25/min) — every lock user queued behind it
 *  (judge-butler tick timed out at 600 s for 2.5 h). */
export function recordAllocEvents(path: string, events: readonly AllocLedgerEvent[]): void {
  if (events.length === 0) return;
  const text = events.map(event => JSON.stringify(event)).join('\n') + '\n';
  parseResourceLedgerEvents(text);
  withLedgerLock(path, () => appendFileSync(path, text, { encoding: 'utf8', flag: 'a' }));
}

/* Read the large prefix without holding the writer lock. Under lock, verify the file is still the same prefix and
 * read ONLY its appended suffix. If compaction replaced or rewrote it, release the lock and rebuild outside it.
 * The signature covers the head and the end of the observed prefix; the inode/size check catches rotation/truncation.
 * All ledger writers share the same lock, so the suffix is stable until the callback finishes. */
function withLedgerTail<T>(path: string, prepare: (prefix: ResourceLedgerEvent[]) => T,
  decide: (prepared: T, tail: ResourceLedgerEvent[]) => void): void {
  for (let attempt = 0; attempt < 8; attempt++) {
    let prefix: ResourceLedgerEvent[] = [];
    let size = 0;
    let dev: number | undefined;
    let ino: number | undefined;
    let head: Buffer = Buffer.alloc(0);
    let end: Buffer = Buffer.alloc(0);
    try {
      const fd = openSync(path, 'r');
      try {
        const stat = fstatSync(fd);
        dev = stat.dev; ino = stat.ino;
        const bytes = readSlice(fd, 0, stat.size);
        if (bytes.length !== stat.size) continue;
        // A partial final row belongs to the suffix (and is never parsed in isolation).
        const boundary = bytes.lastIndexOf(0x0a) + 1;
        size = boundary;
        prefix = boundary ? parseResourceLedgerEvents(bytes.subarray(0, boundary).toString('utf8')) : [];
        head = bytes.subarray(0, Math.min(size, TAIL_SIG_BYTES));
        end = bytes.subarray(Math.max(0, size - TAIL_SIG_BYTES), size);
      } finally { closeSync(fd); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const prepared = prepare(prefix);
    let committed = false;
    withLedgerLock(path, () => {
      const fd = openSync(path, 'a+');
      try {
        const stat = fstatSync(fd);
        if ((dev === undefined ? stat.size !== 0 : stat.dev !== dev || stat.ino !== ino || stat.size < size)
          || !readSlice(fd, 0, head.length).equals(head)
          || !readSlice(fd, Math.max(0, size - end.length), end.length).equals(end)) return;
        const suffix = readSlice(fd, size, stat.size - size);
        if (suffix.length !== stat.size - size) return;
        let tail: ResourceLedgerEvent[];
        try { tail = suffix.length ? parseResourceLedgerEvents(suffix.toString('utf8')) : []; }
        catch (error) {
          if (suffix.length && suffix[suffix.length - 1] !== 0x0a) throw new Error(`resource ledger: incomplete last line (${suffix.length} bytes)`, { cause: error });
          throw error;
        }
        if (suffix.length && suffix[suffix.length - 1] !== 0x0a) appendFileSync(path, '\n', { encoding: 'utf8', flag: 'a' });
        decide(prepared, tail);
        committed = true;
      } finally { closeSync(fd); }
    });
    if (committed) return;
  }
  throw new Error('resource ledger changed while planning write; retry');
}

/** ALLOCATION-BUDGET — prepare outside the lock, then decide against the appended suffix under it. */
export function recordAllocEventsWith(path: string, build: (events: ResourceLedgerEvent[]) => readonly AllocLedgerEvent[]): AllocLedgerEvent[] {
  let appended: AllocLedgerEvent[] = [];
  withLedgerTail(path, events => events, (prefix, tail) => {
    const lines = build(prefix.concat(tail));
    if (lines.length === 0) return;
    const text = lines.map(event => JSON.stringify(event)).join('\n') + '\n';
    parseResourceLedgerEvents(text);
    appendFileSync(path, text, { encoding: 'utf8', flag: 'a' });
    appended = [...lines];
  });
  return appended;
}

/** HOSTS-FROM-REGISTRY-TAGS — prepare the prefix outside the lock; the planner sees all concurrent tail events inside it. */
export function recordWorldEventsWith(path: string,
  build: (events: ResourceLedgerEvent[], tail: ResourceLedgerEvent[]) => readonly WorldLedgerEvent[]): WorldLedgerEvent[];
export function recordWorldEventsWith<T>(path: string,
  prepare: (events: ResourceLedgerEvent[]) => T,
  build: (prepared: T, tail: ResourceLedgerEvent[]) => readonly WorldLedgerEvent[]): WorldLedgerEvent[];
export function recordWorldEventsWith<T = ResourceLedgerEvent[]>(path: string,
  buildOrPrepare: ((events: ResourceLedgerEvent[], tail: ResourceLedgerEvent[]) => readonly WorldLedgerEvent[]) | ((events: ResourceLedgerEvent[]) => T),
  maybeBuild?: (prepared: T, tail: ResourceLedgerEvent[]) => readonly WorldLedgerEvent[]): WorldLedgerEvent[] {
  let appended: WorldLedgerEvent[] = [];
  const append = (lines: readonly WorldLedgerEvent[]): void => {
    if (lines.length === 0) return;
    parseResourceLedgerEvents(lines.map(event => JSON.stringify(event)).join('\n') + '\n');
    appendWorldBatch(path, lines, () => decisionLedger(path), true);
    appended = [...lines];
  };
  if (maybeBuild) {
    withLedgerTail(path, buildOrPrepare as (events: ResourceLedgerEvent[]) => T,
      (prepared, tail) => append(maybeBuild(prepared, [...tail, ...readHeldRows(path)])));
  } else {
    withLedgerDecision(path, () => append((buildOrPrepare as (events: readonly ResourceLedgerEvent[]) => readonly WorldLedgerEvent[])(decisionLedger(path))));
  }
  return appended;
}

/** The same door for a callback that only reads. It gets the shared, frozen rows, so nothing is copied: on 12-23 the copy of 221,731 rows
 *  took 1.7 s for every write, and the readiness sweep writes once per server while other servers' answers wait to be read.
 *  `build` runs before the lock is taken, and its rows are written when no world row came in between; otherwise it runs again inside
 *  (12-23: on the loaded HQ each write held the lock for 2 to 6 s with 0.3 s of work in it, 40 of 90 s for one sweep). So `build` may
 *  run twice, and it decides from world rows only. Every other caller stays on `recordWorldEventsWith`, which runs it once, inside the lock.
 *  Returns how many rows were written: 0 when the lock was refused. */
export function decideWorldEvents(path: string, build: (events: readonly ResourceLedgerEvent[]) => readonly WorldLedgerEvent[]): number {
  let written = 0;
  const buildValidated = (events: readonly ResourceLedgerEvent[]): readonly WorldLedgerEvent[] => {
    const rows = build(events), text = rows.map(event => `${JSON.stringify(event)}\n`).join('');
    if (text) parseResourceLedgerEvents(text);
    return rows;
  };
  let before: readonly ResourceLedgerEvent[] | null = null, early: readonly WorldLedgerEvent[] = [];
  try { before = readResourceLedgerShared(path); } catch { /* the read inside the lock reports it */ }
  if (before) early = buildValidated(before);
  withLedgerLock(path, () => {
    const now = decisionLedger(path);
    const beforeBase = before && (overlayBases.get(before) ?? before);
    const nowBase = overlayBases.get(now) ?? now;
    const heldUnchanged = before !== null && JSON.stringify(readHeldRowsFromSnapshot(before)) === JSON.stringify(readHeldRowsFromSnapshot(now));
    const grew = beforeBase !== null && nowBase.length >= beforeBase.length && (beforeBase.length === 0 || (nowBase[0] === beforeBase[0] && nowBase[beforeBase.length - 1] === beforeBase[beforeBase.length - 1]));
    const rows = heldUnchanged && grew && !nowBase.slice(beforeBase!.length).some(event => event.event.startsWith('world-')) ? early : buildValidated(now);
    appendWorldBatch(path, rows, () => now, true);
    written = rows.length;
  });
  return written;
}

/** Persist one admitted proxy invocation before the response is returned. */
export function recordLlmProxyCall(event: Extract<ResourceLedgerEvent, { event: 'llm-proxy-call' }>, path = resourceLedgerPath()): void {
  withLedgerLock(path, () => appendEvent(event, path));
}

export function beginResourceLease(input: Omit<ResourceLease, 'id' | 'startedAt' | 'heartbeatAt' | 'endedAt' | 'endReason' | 'stoppedBy'> & { now?: Date }, path?: string): ResourceLease {
  if (!validFp(input.fp) || !validHost(input.host) || !RESOURCE_LANES.includes(input.lane) || !positive(input.ttlMs)) throw new Error('invalid resource lease identity or ttl');
  if (Object.values(input.resources).some(value => value !== undefined && (!Number.isFinite(value) || value < 0))) throw new Error('invalid resource lease quantity');
  if (input.mission.pr !== undefined && (!Number.isSafeInteger(input.mission.pr) || input.mission.pr < 1)) throw new Error('invalid resource lease PR');
  const now = input.now ?? new Date();
  const lease: ResourceLease = { id: input.fp, fp: input.fp, host: input.host, lane: input.lane,
    resources: input.resources, mission: input.mission, ttlMs: input.ttlMs,
    heartbeatAt: now.toISOString(), startedAt: now.toISOString() };
  withLedgerDecision(path ?? resourceLedgerPath(), () => {
    const target = path ?? resourceLedgerPath();
    const prior = activeResourceLeases(decisionLedger(target)).find(item => item.id === lease.id);
    if (prior) throw new Error(`resource lease already active: ${lease.id}`);
    appendEvent({ event: 'lease-created', at: now.toISOString(), lease }, target);
  });
  return lease;
}

export function heartbeatResourceLease(id: string, resources?: ResourceLease['resources'], now = new Date(), path?: string): void {
  if (resources && Object.values(resources).some(value => value !== undefined && (!Number.isFinite(value) || value < 0))) {
    throw new Error('invalid resource lease quantity');
  }
  const target = path ?? resourceLedgerPath();
  withLedgerDecision(target, () => {
    if (!activeResourceLeases(decisionLedger(target)).some(lease => lease.id === id)) throw new Error(`active resource lease not found: ${id}`);
    appendEvent({ event: 'lease-heartbeat', at: now.toISOString(), id, heartbeatAt: now.toISOString(), ...(resources ? { resources } : {}) }, target);
  });
}

export function endResourceLease(id: string, reason: string, stoppedBy: string, now = new Date(), path?: string): void {
  if (!reason.trim() || !stoppedBy.trim()) throw new Error('resource lease end requires reason and stoppedBy');
  const target = path ?? resourceLedgerPath();
  withLedgerDecision(target, () => {
    if (!activeResourceLeases(decisionLedger(target)).some(lease => lease.id === id)) throw new Error(`active resource lease not found: ${id}`);
    appendEvent({ event: 'lease-ended', at: now.toISOString(), id, reason: reason.trim(), stoppedBy: stoppedBy.trim() }, target);
  });
}

/** Append the final reaped event only if the observed lease version is still current under the ledger lock. */
export function reapResourceLeaseIfCurrent(input: { id: string; expectedHeartbeatAt: string; expectedExpiresAtMs: number; observedAtMs: number; reason?: 'expired-and-absent' | 'machine-disappeared' }, path?: string): boolean {
  if (!input.id.trim() || !Number.isFinite(Date.parse(input.expectedHeartbeatAt))
    || !Number.isSafeInteger(input.expectedExpiresAtMs) || !Number.isSafeInteger(input.observedAtMs)
    || (input.reason === 'machine-disappeared' && input.observedAtMs < Date.parse(input.expectedHeartbeatAt))
    || (input.reason !== 'machine-disappeared' && input.observedAtMs < input.expectedExpiresAtMs)) return false;
  const target = path ?? resourceLedgerPath();
  let reaped = false;
  withLedgerDecision(target, () => {
    const current = activeResourceLeases(decisionLedger(target)).find(lease => lease.id === input.id);
    if (!current || current.heartbeatAt !== input.expectedHeartbeatAt
      || Date.parse(current.heartbeatAt) + current.ttlMs !== input.expectedExpiresAtMs
      || (input.reason === 'machine-disappeared' && input.observedAtMs < Date.parse(current.heartbeatAt))
      || (input.reason !== 'machine-disappeared'
        && input.observedAtMs < Date.parse(current.heartbeatAt) + current.ttlMs)) return;
    const at = new Date(input.observedAtMs).toISOString();
    appendEvent({ event: 'lease-reaped', at, id: current.id, expectedHeartbeatAt: input.expectedHeartbeatAt,
      expectedExpiresAt: new Date(input.expectedExpiresAtMs).toISOString(), observedAt: at, reason: input.reason ?? 'expired-and-absent' }, target);
    reaped = true;
  });
  return reaped;
}
