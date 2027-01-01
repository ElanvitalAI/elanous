// RES-LEDGER-ONE-READ — resource observations inside the lease ledger (resource-ledger/events.jsonl) — not a new ledger
// (LOOP-AGENTS §1 «정본 원장 넷 · 새 tsv/json 원장 금지»). Design: GUARDIAN-RESOURCE-LEDGER-SMALLWIN §A3 «관측».
//
// S: the resource truth (phase · environment contract · slots · pods · digest · subscriptions) lived in operator files
//    the product never reads; the ledger held 0 such facts, so «what does the fleet look like now» had no one read.
// C: seven observation kinds, appended by RES's own scripts through the owner-auth POST /v1/ops/resources/observations —
//    the product never learns where those files live.
// A: `eln resources status` folds the latest observation per (subject, kind); one older than the policy's stale window
//    (graphs/policies/resource-observation.yaml) reads `unknown` — unknown is not free capacity (§A3 판단 근거 ④).
//
// 세 얼굴 — 관측: these events ⊕ `eln resources status` (each cell carries its age) · 판단 근거: latest per (subject,
// kind) · stale ⇒ unknown · a host outside the user config still gets a row once observed · 수복과 인계: a stale or RED row
// is RES's to act on (the guardian's shadow table — GUARDIAN-PHASE-SHADOW — reads the same fold).
// Pure: types + validation + the fold (resource-ledger.ts validates every line with this before it accepts or appends it).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export const RESOURCE_OBSERVATION_EVENT_TYPES = [
  'phase-declared', 'phase-policy', 'vm-state-observed', 'pool-gate-observed',
  'host-util-observed', 'subscription-observed', 'image-pin-observed', 'brain-observed',
  'hq-memory-observed',
] as const;
export type ResourceObservationEventType = typeof RESOURCE_OBSERVATION_EVENT_TYPES[number];

interface ObservationBase {
  /** When the fact was measured (not when it was posted). */
  at: string;
  /** Who measured / declared it (a writer label, e.g. the RES script name). */
  by: string;
  /** Nexus receive time, stamped by the POST handler; a future `at` is bounded by it. */
  receivedAt?: string;
}
export interface PhaseDeclaredObservation extends ObservationBase { event: 'phase-declared'; phase: string; since: string }
export interface PhasePolicyObservation extends ObservationBase { event: 'phase-policy'; phase: string; version: string }
export interface VmStateObservation extends ObservationBase { event: 'vm-state-observed'; host: string; state: string }
/** One pool member's environment contract (registry name · image digest == pin · credential call · verdict · membership). */
export interface PoolGateObservation extends ObservationBase {
  event: 'pool-gate-observed'; host: string;
  registry: string; imagePin: string; credCall: string; status: string; inPool: boolean; note?: string;
}
export interface HostUtilObservation extends ObservationBase {
  event: 'host-util-observed'; host: string;
  slotsUsed: number | null; slotsCap: number | null; pods: number | null; load1?: number | null;
}
export interface SubscriptionObservation extends ObservationBase {
  event: 'subscription-observed'; provider: string; usedPercent: number | null; resetAt?: string | null;
}
export interface ImagePinObservation extends ObservationBase { event: 'image-pin-observed'; host: string; digest: string }
/** GUARDIAN-BRAIN-ROUTER — one brain supply fact on one host (kit/brain-door): a sign-in check, a call that worked, or a call
 *  that failed (classified). `provider` = the usage-snapshot provider (codex · claude · agy · grok · zai · openrouter). */
export interface BrainObservation extends ObservationBase {
  event: 'brain-observed'; host: string; provider: string; fact: 'signin' | 'ok' | 'fail' | 'work';
  loginHash?: string | null; account?: string; route?: string; signedIn?: boolean; class?: string; error?: string; resetAt?: string | null; consumer?: string;
  /** fact `fail` of a body's report without a call answer: the fault its words alone would suggest. It holds nothing. */ looksLike?: string;
  /** a one-way short name of the vendor account behind the login (never the mail or the id) */ login?: string;
  /** fact `work`: a finished piece of work of this kind (implement · write · judge) and whether it succeeded — it holds and clears nothing */ work?: string; done?: boolean; /** the brain itself gave no answer, and not the goal or the server failed */ fault?: boolean;
}

/** GUARDIAN-HQ-MEMORY-SWAP-ORGAN — one host's swap %, top RSS, and process version/age. `action` names a successful pressure action; `not-taken` preserves blocked execution and `none` means below threshold. */
export interface HqMemoryProcessObservation {
  readonly pid: number;
  readonly rssKb: number;
  readonly version: string;
  readonly ageSec: number | null;
  readonly command: string;
}
export interface HqMemoryObservation extends ObservationBase {
  event: 'hq-memory-observed';
  host: string;
  swapUsedPercent: number;
  swapThresholdPercent: number;
  topRss: readonly HqMemoryProcessObservation[];
  /** Long-lived processes whose version is older than the current board. */
  staleProcesses: readonly HqMemoryProcessObservation[];
  /** A successful action receipt, `none` below threshold, or `not-taken` for suppressed/unavailable/failed execution. */
  action: 'reclaim' | 'reroute' | 'none' | 'not-taken';
  actionRef?: string;
}

export type ResourceObservationEvent =
  | PhaseDeclaredObservation | PhasePolicyObservation | VmStateObservation | PoolGateObservation
  | HostUtilObservation | SubscriptionObservation | ImagePinObservation | BrainObservation
  | HqMemoryObservation;

const ts = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= 500;
const host = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/u.test(v);
const count = (v: unknown) => v === null || (Number.isFinite(v) && Number(v) >= 0);

export const isResourceObservationEventType = (v: unknown): v is ResourceObservationEventType =>
  typeof v === 'string' && (RESOURCE_OBSERVATION_EVENT_TYPES as readonly string[]).includes(v);

export function validResourceObservationEvent(row: Record<string, unknown>): boolean {
  if (!isResourceObservationEventType(row.event) || !ts(row.at) || !text(row.by)) return false;
  if (row.receivedAt !== undefined && !ts(row.receivedAt)) return false;
  switch (row.event) {
    case 'phase-declared': return text(row.phase) && ts(row.since);
    case 'phase-policy': return text(row.phase) && text(row.version);
    case 'vm-state-observed': return host(row.host) && text(row.state);
    case 'pool-gate-observed':
      return host(row.host) && ['registry', 'imagePin', 'credCall', 'status'].every(key => text(row[key]))
        && typeof row.inPool === 'boolean' && (row.note === undefined || typeof row.note === 'string');
    case 'host-util-observed':
      return host(row.host) && count(row.slotsUsed) && count(row.slotsCap) && count(row.pods)
        && (row.load1 === undefined || count(row.load1));
    case 'subscription-observed':
      return text(row.provider) && count(row.usedPercent)
        && (row.resetAt === undefined || row.resetAt === null || ts(row.resetAt));
    case 'image-pin-observed': return host(row.host) && text(row.digest);
    case 'brain-observed':
      return host(row.host) && text(row.provider) && (row.fact === 'signin' || row.fact === 'ok' || row.fact === 'fail' || (row.fact === 'work' && text(row.work) && typeof row.done === 'boolean'))
        && (row.fact !== 'signin' || typeof row.signedIn === 'boolean') && (row.fact !== 'fail' || text(row.class))
        && (row.loginHash === undefined || row.loginHash === null || (typeof row.loginHash === 'string' && /^[0-9a-f]{64}$/u.test(row.loginHash)))
        && (['account', 'route', 'consumer', 'work'] as const).every(k => row[k] === undefined || text(row[k]))
        && (row.login === undefined || (typeof row.login === 'string' && /^[0-9a-f]{8}$/u.test(row.login)))
        && (row.error === undefined || (typeof row.error === 'string' && row.error.length <= 500))
        && (row.resetAt === undefined || row.resetAt === null || ts(row.resetAt));
    case 'hq-memory-observed':
      return host(row.host) && percent(row.swapUsedPercent) && percent(row.swapThresholdPercent)
        && (row.action === 'reclaim' || row.action === 'reroute' || row.action === 'none' || row.action === 'not-taken')
        && (row.action === 'reclaim' || row.action === 'reroute' ? text(row.actionRef) : row.actionRef === undefined)
        && memoryProcs(row.topRss, 5) && memoryProcs(row.staleProcesses);
  }
}

function percent(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
}
function memoryProcs(v: unknown, cap = Number.MAX_SAFE_INTEGER): boolean {
  if (!Array.isArray(v) || v.length > cap) return false;
  return v.every(row => {
    if (!row || typeof row !== 'object') return false;
    const proc = row as { pid?: unknown; rssKb?: unknown; version?: unknown; ageSec?: unknown; command?: unknown };
    return typeof proc.pid === 'number' && Number.isInteger(proc.pid) && proc.pid > 0
      && typeof proc.rssKb === 'number' && Number.isFinite(proc.rssKb) && proc.rssKb >= 0
      && typeof proc.version === 'string' && proc.version.length > 0 && proc.version.length <= 40
      && (proc.ageSec === null || (typeof proc.ageSec === 'number' && Number.isFinite(proc.ageSec) && proc.ageSec >= 0))
      && typeof proc.command === 'string' && proc.command.length > 0 && proc.command.length <= 500;
  });
}

// ── policy (graphs/policies/resource-observation.yaml) ────────────────────────────────────────────────────────────

export interface ResourceObservationPolicy { readonly staleAfterMin: number }
export function parseResourceObservationPolicy(source: string): ResourceObservationPolicy {
  const raw = parse(source) as { version?: unknown; observation?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('resource-observation policy: version must be 1');
  const n = raw.observation?.stale_after_min;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0)
    throw new Error('resource-observation policy: observation.stale_after_min must be a positive number');
  return { staleAfterMin: n };
}
export const resourceObservationPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'resource-observation.yaml');
export function loadResourceObservationPolicy(path = resourceObservationPolicyPath()): ResourceObservationPolicy {
  if (!existsSync(path)) throw new Error(`resource-observation policy missing: ${path}`);
  return parseResourceObservationPolicy(readFileSync(path, 'utf8'));
}

// ── the one read ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A folded value: the latest observation's fields, or `unknown` once it is older than the stale window (or absent). */
export interface ObservedCell<T> { value: T | 'unknown'; observedAt: string | null; ageSec: number | null }
export interface ResourceStatusHostRow {
  host: string;
  /** In the user config's host list; an observed host outside it still gets a row (configured=false). */
  configured: boolean;
  vm: ObservedCell<string>;
  poolGate: ObservedCell<{ status: string; registry: string; imagePin: string; credCall: string; inPool: boolean }>;
  slots: ObservedCell<{ used: number | null; cap: number | null }>;
  pods: ObservedCell<number | null>;
  digest: ObservedCell<string>;
}
export interface ResourceStatusView {
  at: string;
  staleAfterMin: number;
  phase: ObservedCell<{ phase: string; since: string }>;
  policy: ObservedCell<{ phase: string; version: string }>;
  hosts: ResourceStatusHostRow[];
  subscriptions: Array<{ provider: string } & ObservedCell<{ usedPercent: number | null; resetAt: string | null }>>;
}

/** Effective measurement time: `at`, bounded by the Nexus receive time so a future-dated row cannot stay fresh. */
function observedMs(event: ResourceObservationEvent): number {
  const at = Date.parse(event.at);
  const received = event.receivedAt === undefined ? Number.NaN : Date.parse(event.receivedAt);
  return Number.isFinite(received) ? Math.min(at, received) : at;
}

function latestBy<E extends ResourceObservationEvent>(events: readonly E[], key: (event: E) => string): Map<string, E> {
  const out = new Map<string, E>();
  for (const event of events) {
    const k = key(event);
    const prev = out.get(k);
    if (!prev || observedMs(event) >= observedMs(prev)) out.set(k, event);
  }
  return out;
}

export function resourceStatusView(input: {
  events: readonly { event: string }[];
  configuredHosts: readonly string[];
  now: Date;
  policy: ResourceObservationPolicy;
}): ResourceStatusView {
  const nowMs = input.now.getTime();
  const staleMs = input.policy.staleAfterMin * 60_000;
  const observations = input.events.filter((event): event is ResourceObservationEvent => isResourceObservationEventType(event.event));
  const of = <K extends ResourceObservationEventType>(kind: K) =>
    observations.filter((event): event is Extract<ResourceObservationEvent, { event: K }> => event.event === kind);
  const cell = <E extends ResourceObservationEvent, T>(event: E | undefined, pick: (event: E) => T): ObservedCell<T> => {
    if (!event) return { value: 'unknown', observedAt: null, ageSec: null };
    const ms = observedMs(event);
    const ageMs = Math.max(0, nowMs - ms);
    return { value: ageMs > staleMs ? 'unknown' : pick(event), observedAt: new Date(ms).toISOString(), ageSec: Math.floor(ageMs / 1000) };
  };
  const byHost = <K extends 'vm-state-observed' | 'pool-gate-observed' | 'host-util-observed' | 'image-pin-observed'>(kind: K) =>
    latestBy(of(kind), event => (event as { host: string }).host);
  const vm = byHost('vm-state-observed');
  const gate = byHost('pool-gate-observed');
  const util = byHost('host-util-observed');
  const pin = byHost('image-pin-observed');
  const configured = new Set(input.configuredHosts);
  const hosts = [...new Set([...input.configuredHosts, ...vm.keys(), ...gate.keys(), ...util.keys(), ...pin.keys()])];
  const phase = latestBy(of('phase-declared'), () => 'phase').get('phase');
  const currentPhase = phase && nowMs - observedMs(phase) <= staleMs ? phase.phase : undefined;
  // The policy row that governs is the latest one for the declared phase; without a fresh phase, the latest of any.
  const policies = of('phase-policy');
  const policy = latestBy(currentPhase ? policies.filter(row => row.phase === currentPhase) : policies, () => 'policy').get('policy');
  return {
    at: input.now.toISOString(),
    staleAfterMin: input.policy.staleAfterMin,
    phase: cell(phase, event => ({ phase: event.phase, since: event.since })),
    policy: cell(policy, event => ({ phase: event.phase, version: event.version })),
    hosts: hosts.map(name => ({
      host: name,
      configured: configured.has(name),
      vm: cell(vm.get(name), event => event.state),
      poolGate: cell(gate.get(name), event => ({ status: event.status, registry: event.registry, imagePin: event.imagePin,
        credCall: event.credCall, inPool: event.inPool })),
      slots: cell(util.get(name), event => ({ used: event.slotsUsed, cap: event.slotsCap })),
      pods: cell(util.get(name), event => event.pods),
      digest: cell(pin.get(name), event => event.digest),
    })),
    subscriptions: [...latestBy(of('subscription-observed'), event => event.provider).values()]
      .sort((a, b) => a.provider.localeCompare(b.provider))
      .map(event => ({ provider: event.provider, ...cell(event, row => ({ usedPercent: row.usedPercent, resetAt: row.resetAt ?? null })) })),
  };
}

const age = (sec: number | null) => sec === null ? '관측 없음' : sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m`;
const shown = <T>(cell: ObservedCell<T>, render: (value: T) => string) => cell.value === 'unknown' ? 'unknown' : render(cell.value);
const orUnknown = (value: number | null) => value === null ? 'unknown' : String(value);

/** The one sheet: phase · per host VM · environment contract · slots used/cap · Pod · digest · subscriptions · ages. */
export function renderResourceStatus(view: ResourceStatusView): string[] {
  const lines: string[] = [];
  lines.push(`국면\t${shown(view.phase, value => `${value.phase} (since ${value.since})`)}\t정책 ${shown(view.policy, value => value.version)}\t관측 ${age(view.phase.ageSec)}\t(낡음 기준 ${view.staleAfterMin}분)`);
  lines.push('호스트\tVM\t환경 계약(registry·pin·cred·pool)\t슬롯 used/cap\tPod\tdigest\t관측 나이(관측된 칸 중 가장 낡은 것)');
  for (const row of view.hosts) {
    const ages = [row.vm, row.poolGate, row.slots, row.digest].flatMap(item => item.ageSec === null ? [] : [item.ageSec]);
    const oldest = ages.length === 0 ? null : Math.max(...ages);
    lines.push([
      row.configured ? row.host : `${row.host} (설정 밖)`,
      shown(row.vm, value => value),
      shown(row.poolGate, value => `${value.status} (${value.registry}·${value.imagePin}·${value.credCall}·${value.inPool ? 'Y' : 'N'})`),
      shown(row.slots, value => `${orUnknown(value.used)}/${orUnknown(value.cap)}`),
      shown(row.pods, orUnknown),
      shown(row.digest, value => value),
      age(oldest),
    ].join('\t'));
  }
  for (const sub of view.subscriptions)
    lines.push(`구독\t${sub.provider}\t${shown(sub, value => `${orUnknown(value.usedPercent)}%${value.resetAt ? ` · reset ${value.resetAt}` : ''}`)}\t관측 ${age(sub.ageSec)}`);
  return lines;
}
