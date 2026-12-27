import type { MissingScene } from '../jud-loop-e4/scene-missing.js';
// LOOP-AGENT-SCALE-OUT (0.4.1 P0 · WORKER-UNIFY §6) — shared horizontal scale-out kit for any loop agent.
//
// S: one loop agent (e.g. judge-butler) ran heavy items serially inside a single tick; under burst load
//    (60 judge candidates + 20 E4 runs + 6 security reviews) queue wait breached SLA while remote host slots sat idle.
// C: WORKER-UNIFY integration contract (a) — a leased capsule IS one worker in WorkerRegistryStore (never a second
//    capsule ledger), its ownership key IS the canonical shard key (cell+head, matching CELL-WRITER-LEASE-LEDGER),
//    it projects as an els tab (UnifiedWorkerRegistry), and every scale number comes from agent.yaml `scale:` (0 per-agent TS).
// A: `ScaleOutExecutor` — agent 1 plans/dispatches; leased worker capsules run heavy work bounded by
//    `scale.{queue_age_target_min, max_parallel, per_host, shard_by, lease_ttl_min}`, live host free slots, and the
//    guardian budget gate. Monotonic `WorkerRegistryStore` generation fencing prevents double-signs after capsule death.
import { createUnifiedWorkerRegistry, type UnifiedWorker, type UnifiedWorkerRegistry, type WorkerCompletionOutcome } from '../../els/worker-registry.js';
import type { AgentScalePolicy, ScaleShardBy } from '../../loop-agent/v3/agent-yaml.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { AgentWorkerBridge } from '../../nexus/worker-registry/agent-worker.js';

const MINUTE_MS = 60_000; // not-policy: unit conversion (1 minute in ms)

export type ScaleWorkKind = 'judge-candidate' | 'e4-run' | 'security-review' | 'generic';

export interface ScaleWorkItem {
  readonly id: string;
  readonly kind: ScaleWorkKind;
  readonly cell: string;
  readonly head: string;
  readonly pr?: number;
  readonly enqueuedAtMs: number;
  readonly estDurationMs: number;
  readonly estCostUsd: number;
  /** JUDGE-SCALE-OUT-WIRE: the preferred supply lane (e.g. a reviewer half) — a plan without it never blocks the item. */
  readonly scenePath?: string;
  readonly lane?: string;
}

/**
 * One host as the GUARDIAN measures it NOW. `freeSlots` is the LIVE free count — already net of everything running there,
 * this agent's own capsules included (JSO-REMOTE-4HOST: subtracting our capsules again halved the room). Room on a host =
 * min(per_host − ours, freeSlots − leased this tick).
 */
export interface ScaleHostCapacity {
  readonly name: string;
  readonly freeSlots: number;
  readonly healthy: boolean;
}

/**
 * JUDGE-SCALE-OUT-WIRE (대표 12-01 17:4x «리뷰·구현 LLM 은 수호자가 일괄 공급»): one supply lane of the GUARDIAN's plan (a reviewer /
 * model line and its concurrent capacity). The executor never reads a reviewer table itself — the plan comes in through
 * setLanes (src/loop-agent/v3/scale-out-kind.ts guardianSupplyPlan · TODO cell GUARDIAN-LLM-SUPPLY).
 */
export interface ScaleSupplyLane {
  readonly name: string;
  readonly cap: number;
  readonly healthy: boolean;
}

/** One L0 card the dispatcher owes (budget refusal episode) — the dispatch kind posts it, deduped per episode. */
export interface ScaleL0Card {
  readonly atMs: number;
  readonly agentId: string;
  readonly reason: string;
  readonly queued: number;
}

export interface GuardianBudgetRequest {
  readonly agentId: string;
  readonly host: string;
  readonly item: ScaleWorkItem;
  readonly activeParallel: number;
  readonly nowMs: number;
}

export type GuardianBudgetDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface GuardianBudgetGate {
  authorize(req: GuardianBudgetRequest): GuardianBudgetDecision;
}

export interface LeasedCapsule {
  readonly capsuleId: string;
  readonly workerId: string;
  readonly paneId: string;
  readonly shardKey: string;
  readonly generation: number;
  readonly host: string;
  readonly item: ScaleWorkItem;
  readonly startedAtMs: number;
  readonly leaseExpiresAtMs: number;
  /** the supply lane the capsule runs on (absent when no plan is set) */
  readonly lane?: string;
}

export interface ScaleOutEvent {
  readonly atMs: number;
  readonly kind:
    | 'enqueued'
    | 'duplicate-coalesced'
    | 'leased'
    | 'lease-conflict'
    | 'budget-refused'
    | 'capsule-died'
    | 'capsule-reassigned'
    | 'committed'
    | 'commit-fenced'
    | 'lease-renewed'
    | 'scaled-to-zero'
    | 'door-failed'
    | 'parked'
    | 'unparked'
    | 'reconciled-out'
    | 'breaker-probe';
  readonly shardKey?: string;
  readonly capsuleId?: string;
  readonly workerId?: string;
  readonly host?: string;
  readonly generation?: number;
  readonly workKind?: ScaleWorkKind;
  readonly reason?: string;
}

export interface ScaleOutMetrics {
  enqueuedTotal: number;
  uniqueShardsEnqueued: number;
  duplicateCoalesced: number;
  completedTotal: number;
  completedByKind: Record<ScaleWorkKind, number>;
  peakParallel: number;
  peakPerHost: Record<string, number>;
  maxQueueAgeMs: number;
  doubleSignAttemptsBlocked: number;
  leaseConflictsBlocked: number;
  capsuleDeaths: number;
  reassignedCount: number;
  budgetRefusedCount: number;
  elsTabsOpened: number;
  scaledToZeroCount: number;
}

export type CommitResult =
  | { readonly ok: true; readonly generation: number }
  | { readonly ok: false; readonly reason: 'missing-lease' | 'stale-generation' | 'wrong-owner' | 'lease-expired' | 'already-committed' };

/** Canonical ownership key matching CELL-WRITER-LEASE-LEDGER semantics (cell+head). */
export function shardKeyFor(shardBy: ScaleShardBy, item: Pick<ScaleWorkItem, 'id' | 'cell' | 'head' | 'pr'>): string {
  const cell = item.cell.trim().toUpperCase();
  const head12 = item.head.trim().slice(0, 12).toLowerCase();
  if (shardBy === 'cell+head') return `${cell}@${head12}`;
  if (shardBy === 'cell') return cell;
  if (shardBy === 'pr+head') return `PR#${item.pr ?? 0}@${head12}`;
  return item.id.trim();
}

export function leaseWorkerIdFor(agentId: string, shardKey: string): string {
  return `scale:${agentId}:${shardKey}`;
}

/** Pure sizing calculation: how many capsules should run concurrently to keep queue age under `queueAgeTargetMin`. */
export function desiredCapsuleCount(input: {
  readonly policy: AgentScalePolicy;
  readonly queue: readonly ScaleWorkItem[];
  readonly activeCount: number;
  readonly requestLease?: boolean;
  readonly totalHostSlots: number;
  readonly nowMs: number;
  /** observed real ÷ estimated duration (≥ 1 · learned from committed capsules) — an optimistic estimate scales the work up */
  readonly durationRatio?: number;
}): number {
  const { policy, queue, activeCount, totalHostSlots, nowMs } = input;
  const ratio = Math.max(1, input.durationRatio ?? 1);
  const pending = queue.length + activeCount;
  if (pending === 0) return 0;
  const hardCap = Math.min(policy.maxParallel, totalHostSlots, pending);
  if (hardCap <= 0) return 0;
  if (queue.length === 0) return Math.min(activeCount, hardCap);

  const targetMs = policy.queueAgeTargetMin * MINUTE_MS;
  let oldestAgeMs = 0;
  let totalWorkMs = 0;
  for (const item of queue) {
    const age = Math.max(0, nowMs - item.enqueuedAtMs);
    if (age > oldestAgeMs) oldestAgeMs = age;
    totalWorkMs += Math.max(1, item.estDurationMs) * ratio;
  }
  const remainingWindowMs = Math.max(1, targetMs - oldestAgeMs);
  const needed = Math.ceil(totalWorkMs / remainingWindowMs);
  // A self pick requests one new assignment even when existing workers cover the age target.
  const requested = input.requestLease ? activeCount + 1 : 1;
  return Math.min(hardCap, Math.max(requested, needed));
}

export interface ScaleOutExecutorOpts {
  readonly agentId: string;
  readonly policy: AgentScalePolicy;
  readonly registry: WorkerRegistryStore;
  readonly elsRegistry?: UnifiedWorkerRegistry;
  readonly now?: () => number;
}

interface InternalLease {
  readonly lease: LeasedCapsule;
  completeCb: ((outcome: WorkerCompletionOutcome, reason: string | null) => void) | null;
  state: 'working' | 'done' | 'failed' | 'stalled';
  /** the live lease expiry (renewLease moves it · the LeasedCapsule handed out keeps the first one) */
  expiresAtMs: number;
}

/**
 * Shared scale-out executor for ANY loop agent declaring `scale:` in `agent.yaml`.
 * Uses `WorkerRegistryStore` as the single lease/generation ledger (no duplicate capsule ledger)
 * and projects every active capsule into `UnifiedWorkerRegistry` (`els` tabs).
 */
export class ScaleOutExecutor {
  readonly agentId: string;
  readonly policy: AgentScalePolicy;
  readonly registry: WorkerRegistryStore;
  readonly workerBridge: AgentWorkerBridge;
  readonly elsRegistry: UnifiedWorkerRegistry;
  private readonly nowFn: () => number;
  private readonly queue: ScaleWorkItem[] = [];
  private readonly active = new Map<string, InternalLease>(); // keyed by workerId
  private readonly missingScenes = new Map<string, MissingScene>();

  holdScene(lease: LeasedCapsule, path?: string): void {
    const { cell, head } = lease.item;
    path ??= lease.item.scenePath;
    this.missingScenes.set(lease.shardKey, { cell, head, ...(path ? { path } : {}) });
  }

  // Keep the unsigned commit across wakes. An unavailable mailbox retries delivery only.
  refreshScenes(port: { present(path: string): boolean; supply(row: MissingScene): void }): void {
    for (const [key, row] of this.missingScenes) {
      const present = !!row.path && port.present(row.path);
      if (present && row.wasPresent === false) {
        this.committedShards.delete(key);
        this.missingScenes.delete(key);
        continue;
      }
      row.wasPresent = present;
      if (!row.sent) {
        port.supply(row);
        row.sent = true;
      }
    }
  }

  private readonly committedShards = new Set<string>();
  private readonly committedItems = new Set<string>();
  private readonly knownShards = new Set<string>();
  private readonly events: ScaleOutEvent[] = [];
  private capsuleSeq = 0;
  private hadActive = false;
  private lanes: readonly ScaleSupplyLane[] | null = null;
  private readonly kindCaps = new Map<ScaleWorkKind, number>();
  private readonly cards: ScaleL0Card[] = [];
  private budgetEpisodeOpen = false;
  private readonly durationRatios: number[] = [];
  /** SCALE-POISON-PARK: door failures per item id (cell/PR@head) · back-off gate · parked items (12-06 · the same 12 failures re-leased >1100 times) */
  private readonly attempts = new Map<string, { n: number; lastAtMs: number; reason: string; infra?: number }>();
  private readonly notBefore = new Map<string, number>();
  private readonly parked = new Map<string, { untilMs: number; atMs: number; reason: string; attempts: number; shardKey?: string }>();
  // The listed pulse has one outstanding pick batch per agent. Keep its assignment through routine wakes.
  lastDispatchPick?: ScaleOutState['lastDispatchPick'];
  /** SCALE-POISON-PARK breaker: open = at most `probe` new capsules this tick (half-open) — null = closed */
  private breakerProbe: number | null = null;

  readonly metrics: ScaleOutMetrics = {
    enqueuedTotal: 0,
    uniqueShardsEnqueued: 0,
    duplicateCoalesced: 0,
    completedTotal: 0,
    completedByKind: { 'judge-candidate': 0, 'e4-run': 0, 'security-review': 0, generic: 0 },
    peakParallel: 0,
    peakPerHost: {},
    maxQueueAgeMs: 0,
    doubleSignAttemptsBlocked: 0,
    leaseConflictsBlocked: 0,
    capsuleDeaths: 0,
    reassignedCount: 0,
    budgetRefusedCount: 0,
    elsTabsOpened: 0,
    scaledToZeroCount: 0,
  };

  constructor(opts: ScaleOutExecutorOpts) {
    this.agentId = opts.agentId;
    this.policy = opts.policy;
    this.registry = opts.registry;
    this.elsRegistry = opts.elsRegistry ?? createUnifiedWorkerRegistry({ now: () => new Date(this.nowFn()) });
    this.nowFn = opts.now ?? (() => Date.now());
    this.workerBridge = new AgentWorkerBridge({
      store: this.registry,
      now: () => new Date(this.nowFn()),
    });
  }

  /** GUARDIAN supply plan (reviewer / model lanes · each with its concurrent cap) — null = no lane bound. In-flight capsules keep their lane. */
  setLanes(lanes: readonly ScaleSupplyLane[] | null): void {
    this.lanes = lanes ? lanes.map((l) => ({ ...l })) : null;
  }

  /** Per-kind concurrent cap (e.g. security-review ≤ review slot cap − what the review loop holds) — null removes it. */
  setKindCap(kind: ScaleWorkKind, cap: number | null): void {
    if (cap === null) this.kindCaps.delete(kind);
    else this.kindCaps.set(kind, Math.max(0, Math.floor(cap)));
  }

  /** L0 cards owed (one per budget-refusal episode · an episode ends at the next granted lease). */
  l0Cards(): readonly ScaleL0Card[] {
    return [...this.cards];
  }

  /** Hand the owed cards to the poster once (the dispatch kind mails them). */
  drainL0Cards(): ScaleL0Card[] {
    return this.cards.splice(0);
  }

  /**
   * A live capsule's heartbeat: extend its lease by lease_ttl_min. Only the current owner at the current generation while still
   * working may renew — a dead capsule never renews, so reap still reassigns it after the TTL (JSO-LEASE-FENCE).
   */
  renewLease(lease: LeasedCapsule, nowMs = this.nowFn()): boolean {
    const entry = this.active.get(lease.workerId);
    const row = this.registry.getWorker(lease.workerId);
    if (!entry || !row || entry.lease.capsuleId !== lease.capsuleId || row.generation !== lease.generation || row.owner !== lease.capsuleId) return false;
    if (entry.state !== 'working' || row.actualState !== 'working' || nowMs >= entry.expiresAtMs) return false;
    entry.expiresAtMs = nowMs + this.policy.leaseTtlMin * MINUTE_MS;
    this.events.push({ atMs: nowMs, kind: 'lease-renewed', shardKey: lease.shardKey, capsuleId: lease.capsuleId, workerId: lease.workerId, generation: lease.generation });
    return true;
  }

  /** observed real ÷ estimated duration (median of committed capsules · ≥ 1) */
  durationRatio(): number {
    if (!this.durationRatios.length) return 1;
    const xs = [...this.durationRatios].sort((a, b) => a - b);
    return Math.max(1, xs[Math.floor(xs.length / 2)]!);
  }

  /** Enqueue work items; duplicate shard keys already queued, active, or committed are coalesced (0 duplicate leases). */
  enqueue(items: readonly ScaleWorkItem[], nowMs = this.nowFn()): number {
    let added = 0;
    for (const item of items) {
      this.metrics.enqueuedTotal += 1;
      const key = shardKeyFor(this.policy.shardBy, item);
      const workerId = leaseWorkerIdFor(this.agentId, key);
      const alreadyQueued = this.queue.some((q) => shardKeyFor(this.policy.shardBy, q) === key);
      const park = this.parked.get(item.id);
      if (park && nowMs >= park.untilMs) {
        this.parked.delete(item.id); this.attempts.delete(item.id);
        this.events.push({ atMs: nowMs, kind: 'unparked', shardKey: key, workKind: item.kind, reason: park.reason });
      }
      if (this.committedShards.has(key) || this.active.has(workerId) || alreadyQueued || this.parked.has(item.id)) {
        this.metrics.duplicateCoalesced += 1;
        this.events.push({ atMs: nowMs, kind: 'duplicate-coalesced', shardKey: key, workKind: item.kind });
        continue;
      }
      this.queue.push(item);
      if (!this.knownShards.has(key)) {
        this.knownShards.add(key);
        this.metrics.uniqueShardsEnqueued += 1;
      }
      this.events.push({ atMs: nowMs, kind: 'enqueued', shardKey: key, workKind: item.kind });
      added += 1;
    }
    return added;
  }

  /** Mark a running capsule as dead/stalled; its work stays uncompleted until lease TTL expires and reap reassigns it. */
  killCapsule(capsuleId: string, nowMs = this.nowFn(), reason = 'capsule-crash'): boolean {
    const entry = [...this.active.values()].find((e) => e.lease.capsuleId === capsuleId);
    if (!entry) return false;
    entry.state = 'stalled';
    this.registry.setActualState(entry.lease.workerId, 'stalled');
    this.metrics.capsuleDeaths += 1;
    this.events.push({
      atMs: nowMs,
      kind: 'capsule-died',
      shardKey: entry.lease.shardKey,
      capsuleId: entry.lease.capsuleId,
      workerId: entry.lease.workerId,
      host: entry.lease.host,
      generation: entry.lease.generation,
      workKind: entry.lease.item.kind,
      reason,
    });
    return true;
  }

  /**
   * SCALE-POISON-PARK (12-06 · judge 0.02 / review 0 over 50 · the same 12 shards re-leased >1100 times while 171/138 waited): a
   * capsule whose door FAILED gives its slot back now (no stalled row held for a TTL), and its item goes to the BACK of the queue
   * behind a back-off (retry_backoff_min × 2^(attempt−1)) — never the front. After retry_max failures of the same item (same
   * cell/PR@head) it is parked for park_min: the body's next enqueue of that item coalesces, a new head is a new item. Without
   * retry_max in agent.yaml the item is only requeued at the back (legacy agents keep retrying).
   */
  failLease(lease: LeasedCapsule, nowMs = this.nowFn(), reason = 'door-failed', cls: 'failed' | 'infra' | 'permanent' = 'failed'): 'requeued' | 'parked' | 'unknown-lease' {
    const entry = this.active.get(lease.workerId);
    if (!entry || entry.lease.capsuleId !== lease.capsuleId) return 'unknown-lease';
    const row = this.registry.getWorker(lease.workerId);
    if (row && row.owner === lease.capsuleId) {
      this.registry.setActualState(lease.workerId, 'failed');
      this.registry.deleteWorker(lease.workerId);
    }
    entry.state = 'failed';
    this.closeElsTab(entry, 'failed', reason);
    this.active.delete(lease.workerId);
    this.events.push({ atMs: nowMs, kind: 'door-failed', shardKey: lease.shardKey, capsuleId: lease.capsuleId, workerId: lease.workerId,
      host: lease.host, generation: lease.generation, workKind: lease.item.kind, reason });
    return this.recordFailure(lease.item, lease.shardKey, nowMs, reason, 'back', cls);
  }

  private recordFailure(item: ScaleWorkItem, shardKey: string, nowMs: number, reason: string, at: 'front' | 'back', cls: 'failed' | 'infra' | 'permanent' = 'failed'): 'requeued' | 'parked' {
    const prev = this.attempts.get(item.id);
    // CAPSULE-OUTCOME-CLASS: an infra failure (slot busy · host refused · requeue exit) is the host's, not the item's — no attempt
    // spent, a flat back-off; a permanent one (PR merged / closed) parks at once.
    const retryMaxPolicy = this.policy.retryMax ?? null;
    // REVIEW-LOOP-SCALE-ORGANS-BUDGET (Terra #43807 r1): infra never retries forever — after retry_max infra failures in a row the
    // next one is counted (an attempt spent · the streak restarts), so an item that only ever fails «infra» still parks.
    const infraRun = cls === 'infra' ? (prev?.infra ?? 0) + 1 : 0;
    if (cls === 'infra' && retryMaxPolicy !== null && infraRun > retryMaxPolicy) cls = 'failed';
    const n = cls === 'infra' ? (prev?.n ?? 0) : cls === 'permanent' && retryMaxPolicy !== null ? Math.max(retryMaxPolicy, (prev?.n ?? 0) + 1) : (prev?.n ?? 0) + 1;
    this.attempts.set(item.id, { n, lastAtMs: nowMs, reason: reason.slice(0, 200), ...(cls === 'infra' ? { infra: infraRun } : {}) });
    const retryMax = this.policy.retryMax ?? null;
    if (cls === 'permanent' || (retryMax !== null && n >= retryMax)) { // permanent parks with or without retry_max (terra r1)
      const parkMs = (this.policy.parkMin ?? this.policy.queueAgeTargetMin) * MINUTE_MS;
      this.parked.set(item.id, { untilMs: nowMs + parkMs, atMs: nowMs, reason: reason.slice(0, 200), attempts: n, shardKey });
      this.notBefore.delete(item.id);
      this.events.push({ atMs: nowMs, kind: 'parked', shardKey, workKind: item.kind, reason: `${n}× ${reason}`.slice(0, 200) });
      return 'parked';
    }
    const backoffMin = at === 'front' ? 0 : this.policy.retryBackoffMin ?? 0; // a crash had no verdict — retry at once, still counted
    if (backoffMin > 0) this.notBefore.set(item.id, nowMs + backoffMin * MINUTE_MS * (cls === 'infra' ? 1 : 2 ** Math.max(0, n - 1)));
    if (at === 'front') this.queue.unshift(item); else this.queue.push(item);
    return 'requeued';
  }

  /**
   * SCALE-POISON-PARK: the body's snapshot is the truth of what still waits. A queued item the source no longer lists (PR merged ·
   * closed · head moved · cell gone · already judged) is dropped; a parked one too (its park ends with it). `null` = the source was
   * unreadable this wake → nothing is dropped. Returns the dropped count.
   */
  reconcileQueue(incoming: readonly ScaleWorkItem[] | null, nowMs = this.nowFn()): number {
    if (incoming === null) return 0;
    const want = new Set(incoming.map((i) => shardKeyFor(this.policy.shardBy, i)));
    const wantIds = new Set(incoming.map((i) => i.id));
    let dropped = 0;
    for (let k = this.queue.length - 1; k >= 0; k--) {
      const it = this.queue[k]!;
      const key = shardKeyFor(this.policy.shardBy, it);
      if (want.has(key)) continue;
      this.queue.splice(k, 1); this.notBefore.delete(it.id); this.attempts.delete(it.id);
      this.knownShards.delete(key); // the source withdrew it — not a drop
      dropped += 1;
      this.events.push({ atMs: nowMs, kind: 'reconciled-out', shardKey: key, workKind: it.kind, reason: 'not-in-source' });
    }
    for (const [id, p] of [...this.parked.entries()]) if (!wantIds.has(id)) { this.parked.delete(id); this.attempts.delete(id); if (p.shardKey) this.knownShards.delete(p.shardKey); }
    return dropped;
  }

  /** SCALE-HEAD-GATE: drop queued items `keep` refuses (closed PR · moved head) — the persisted queue, not only new arrivals. */
  pruneQueue(keep: (item: ScaleWorkItem) => boolean, nowMs = this.nowFn()): number {
    let dropped = 0;
    for (let k = this.queue.length - 1; k >= 0; k--) {
      const it = this.queue[k]!;
      if (keep(it)) continue;
      const key = shardKeyFor(this.policy.shardBy, it);
      this.queue.splice(k, 1); this.notBefore.delete(it.id); this.attempts.delete(it.id); this.knownShards.delete(key);
      dropped += 1;
      this.events.push({ atMs: nowMs, kind: 'reconciled-out', shardKey: key, workKind: it.kind, reason: 'head-gate' });
    }
    return dropped;
  }

  /** SCALE-POISON-PARK breaker (capsule_success_ratio_min): `probe` = at most this many new capsules per tick while open · null closes it. */
  setBreaker(probe: number | null): void {
    this.breakerProbe = probe === null ? null : Math.max(0, Math.floor(probe));
  }

  parkedItems(): ReadonlyArray<{ id: string; untilMs: number; atMs: number; reason: string; attempts: number }> {
    return [...this.parked.entries()].map(([id, p]) => ({ id, ...p }));
  }

  /** Reap expired leases from WorkerRegistryStore, close their els tabs, and requeue uncompleted items for reassignment. */
  reapExpired(nowMs = this.nowFn()): ScaleWorkItem[] {
    const requeued: ScaleWorkItem[] = [];
    for (const [workerId, entry] of [...this.active.entries()]) {
      const row = this.registry.getWorker(workerId);
      const expired = nowMs >= entry.expiresAtMs;
      const missingOrDead = !row || (expired && row.actualState !== 'done');
      if (!expired && !missingOrDead) continue;

      if (row) {
        this.registry.setActualState(workerId, 'failed');
        this.registry.deleteWorker(workerId);
      }
      entry.state = 'failed';
      this.closeElsTab(entry, 'failed', 'lease-expired');
      this.active.delete(workerId);

      if (!this.committedShards.has(entry.lease.shardKey)) {
        // A crashed capsule's item goes back to the front (it never got a verdict) — counted as an attempt, so a shard that kills
        // its capsule every time is parked too (SCALE-POISON-PARK).
        if (this.recordFailure(entry.lease.item, entry.lease.shardKey, nowMs, 'lease-ttl-expired', 'front') === 'requeued') requeued.push(entry.lease.item);
        this.metrics.reassignedCount += 1;
        this.events.push({
          atMs: nowMs,
          kind: 'capsule-reassigned',
          shardKey: entry.lease.shardKey,
          capsuleId: entry.lease.capsuleId,
          workerId,
          host: entry.lease.host,
          generation: entry.lease.generation,
          workKind: entry.lease.item.kind,
          reason: 'lease-ttl-expired',
        });
      }
    }
    this.reapOrphanRows(nowMs);
    this.checkScaledToZero(nowMs);
    return requeued;
  }

  /**
   * JUDGE-BUTLER-PHANTOM-CAPSULE (12-02 22:02→23:4x · 8/8 slots held by rows no lease tracks): a WorkerRegistryStore row
   * of this agent that no in-flight lease owns (the wake that leased it died before saving · its state was lost) is never
   * renewed by anyone, yet dispatchTick counts it as a live capsule. Once it has been quiet for one lease_ttl_min (the same bound a
   * tracked lease gets) it is reaped to failed and deleted, so the slot frees itself. Its work is not lost: the body re-enqueues the shard
   * (not queued · not active · not committed). Deleting the row also fences a still-running straggler's sign (generation).
   */
  private reapOrphanRows(nowMs: number): void {
    const graceMs = this.policy.leaseTtlMin * MINUTE_MS;
    for (const w of this.registry.snapshot().workers) {
      if (w.parent !== this.agentId || this.active.has(w.id)) continue;
      if (w.actualState === 'done' || w.actualState === 'failed') continue;
      const quietSince = Date.parse(w.updatedAt);
      if (Number.isFinite(quietSince) && nowMs - quietSince < graceMs) continue;
      this.registry.setActualState(w.id, 'failed');
      this.registry.deleteWorker(w.id);
      this.metrics.reassignedCount += 1;
      this.events.push({ atMs: nowMs, kind: 'capsule-reassigned', workerId: w.id, ...(w.host ? { host: w.host } : {}), generation: w.generation, reason: 'orphan-row-no-lease' });
    }
  }

  /** One dispatch tick: reap expired leases, size concurrency from queue age, enforce host slots + guardian budget, acquire atomic leases. */
  dispatchTick(input: {
    readonly requestLease?: boolean;
    readonly hosts: readonly ScaleHostCapacity[];
    readonly budgetGate: GuardianBudgetGate;
    readonly nowMs?: number;
  }): readonly LeasedCapsule[] {
    const nowMs = input.nowMs ?? this.nowFn();
    this.reapExpired(nowMs);

    // Measure queue wait age of every waiting item.
    for (const item of this.queue) {
      const age = Math.max(0, nowMs - item.enqueuedAtMs);
      if (age > this.metrics.maxQueueAgeMs) this.metrics.maxQueueAgeMs = age;
    }

    // Active capsules come from the canonical WorkerRegistryStore snapshot (zero duplicate ledger).
    const snap = this.registry.snapshot();
    const liveWorkers = snap.workers.filter((w) => w.parent === this.agentId && w.actualState !== 'done' && w.actualState !== 'failed');
    const activeByHost = new Map<string, number>();
    for (const w of liveWorkers) {
      if (w.host) activeByHost.set(w.host, (activeByHost.get(w.host) ?? 0) + 1);
    }

    // Host room (JSO-REMOTE-4HOST): freeSlots is the guardian's LIVE count (our capsules already in it) — room = min(per_host −
    // ours, freeSlots − leased this tick). The sizing limit per host = min(per_host, ours + freeSlots).
    const healthyHosts = input.hosts.filter((h) => h.healthy);
    const leasedThisTick = new Map<string, number>();
    const hostRoom = (h: ScaleHostCapacity): number => {
      const ours = activeByHost.get(h.name) ?? 0;
      return Math.max(0, Math.min(this.policy.perHost - ours, h.freeSlots - (leasedThisTick.get(h.name) ?? 0)));
    };
    const totalHostRoom = healthyHosts.reduce((sum, h) => sum + hostRoom(h), 0);
    const totalHostLimit = healthyHosts.reduce((sum, h) => sum + Math.min(this.policy.perHost, (activeByHost.get(h.name) ?? 0) + Math.max(0, h.freeSlots)), 0);

    const desired = desiredCapsuleCount({
      policy: this.policy,
      queue: this.queue,
      activeCount: liveWorkers.length,
      requestLease: input.requestLease ?? false,
      totalHostSlots: totalHostLimit,
      nowMs,
      durationRatio: this.durationRatio(),
    });
    const ready = this.queue.filter((q) => (this.notBefore.get(q.id) ?? 0) <= nowMs).length;
    let toSpawn = Math.min(Math.max(0, desired - liveWorkers.length), totalHostRoom, ready);
    if (this.breakerProbe !== null && toSpawn > this.breakerProbe) {
      this.events.push({ atMs: nowMs, kind: 'breaker-probe', reason: `breaker open — ${this.breakerProbe} of ${toSpawn}` });
      toSpawn = this.breakerProbe;
    }
    const spawned: LeasedCapsule[] = [];

    // per-kind and per-lane counts of what runs now (JSO-REVIEW-CAP · RSO-REVIEWER-FAILOVER · RSO-SUPPLY-SWITCH)
    const byKind = new Map<ScaleWorkKind, number>();
    const byLane = new Map<string, number>();
    for (const e of this.active.values()) {
      byKind.set(e.lease.item.kind, (byKind.get(e.lease.item.kind) ?? 0) + 1);
      if (e.lease.lane) byLane.set(e.lease.lane, (byLane.get(e.lease.lane) ?? 0) + 1);
    }
    const laneFor = (item: ScaleWorkItem): string | null | undefined => {
      if (!this.lanes) return undefined; // no supply plan bound — lanes do not gate
      const open = this.lanes.filter((l) => l.healthy && (byLane.get(l.name) ?? 0) < l.cap);
      const pref = open.find((l) => l.name === item.lane);
      if (pref) return pref.name; // the same PR keeps its reviewer while that lane is open
      return open.sort((a, b) => (byLane.get(a.name) ?? 0) - (byLane.get(b.name) ?? 0) || a.name.localeCompare(b.name))[0]?.name ?? null;
    };

    for (let i = 0; i < toSpawn; i++) {
      // Pick the least-busy host with room.
      const host = healthyHosts
        .map((h) => ({ h, used: (activeByHost.get(h.name) ?? 0), room: hostRoom(h) }))
        .filter((x) => x.room > 0)
        .sort((a, b) => a.used - b.used || a.h.name.localeCompare(b.h.name))[0]?.h;
      if (!host) break;

      // The first queued item its kind cap and a supply lane allow (a capped kind does not block the others behind it).
      // JUDGE-BREAKER-PROBE-STUCK: with the breaker open the one probe must be able to answer. A cell whose scene was already found
      // missing is not counted either way, so it is asked only when nothing else can be.
      let idx = -1; let lane: string | null | undefined;
      const order = [...this.queue.keys()];
      if (this.breakerProbe !== null && this.missingScenes.size) {
        const sceneless = new Set([...this.missingScenes.values()].map((m) => m.cell));
        order.sort((a, b) => Number(sceneless.has(this.queue[a]!.cell)) - Number(sceneless.has(this.queue[b]!.cell)));
      }
      for (const k of order) {
        const cand = this.queue[k]!;
        if ((this.notBefore.get(cand.id) ?? 0) > nowMs) continue;
        const cap = this.kindCaps.get(cand.kind);
        if (cap !== undefined && (byKind.get(cand.kind) ?? 0) >= cap) continue;
        const l = laneFor(cand);
        if (l === null) continue;
        idx = k; lane = l; break;
      }
      if (idx < 0) break;
      const item = this.queue[idx]!;
      const shardKey = shardKeyFor(this.policy.shardBy, item);
      const workerId = leaseWorkerIdFor(this.agentId, shardKey);

      if (this.committedShards.has(shardKey)) {
        this.queue.splice(idx, 1);
        this.metrics.duplicateCoalesced += 1;
        continue;
      }

      const auth = input.budgetGate.authorize({
        agentId: this.agentId,
        host: host.name,
        item,
        activeParallel: liveWorkers.length + spawned.length,
        nowMs,
      });
      if (!auth.ok) {
        this.metrics.budgetRefusedCount += 1;
        this.events.push({
          atMs: nowMs,
          kind: 'budget-refused',
          shardKey,
          host: host.name,
          workKind: item.kind,
          reason: auth.reason,
        });
        // one L0 card per refusal episode (JSO-BUDGET-GATE) — the episode ends at the next granted lease
        if (!this.budgetEpisodeOpen) {
          this.budgetEpisodeOpen = true;
          this.cards.push({ atMs: nowMs, agentId: this.agentId, reason: auth.reason, queued: this.queue.length });
        }
        break;
      }
      this.budgetEpisodeOpen = false;

      this.queue.splice(idx, 1);
      byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1);
      if (lane) byLane.set(lane, (byLane.get(lane) ?? 0) + 1);
      leasedThisTick.set(host.name, (leasedThisTick.get(host.name) ?? 0) + 1);
      this.capsuleSeq += 1;
      const capsuleId = `${this.agentId}-cap-${this.capsuleSeq}`;
      const paneId = `els-tab:${capsuleId}`;
      const leaseTtlMs = this.policy.leaseTtlMin * MINUTE_MS;

      let row;
      try {
        // Atomic lease acquisition via shared AgentWorkerBridge.spawnLeasedCapsule (same spawnWorker door as Agent tool).
        const spawnedWorker = this.workerBridge.spawnLeasedCapsule({
          agentId: this.agentId,
          cellId: item.cell,
          head: item.head,
          workerId,
          goal: `${item.kind}:${shardKey}`,
          host: host.name,
          fanout: item.kind,
          capsuleId,
          budget: JSON.stringify({ leaseTtlMs, estCostUsd: item.estCostUsd }),
          paneId,
          eventId: `lease:${capsuleId}`,
        });
        row = spawnedWorker.row;
      } catch (err) {
        this.metrics.leaseConflictsBlocked += 1;
        this.queue.splice(idx, 0, item);
        this.events.push({
          atMs: nowMs,
          kind: 'lease-conflict',
          shardKey,
          capsuleId,
          workerId,
          host: host.name,
          workKind: item.kind,
          reason: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const lease: LeasedCapsule = {
        capsuleId,
        workerId,
        paneId,
        shardKey,
        generation: row.generation,
        host: host.name,
        item,
        startedAtMs: nowMs,
        leaseExpiresAtMs: nowMs + leaseTtlMs,
        ...(lane ? { lane } : {}),
      };
      const internal: InternalLease = { lease, completeCb: null, state: 'working', expiresAtMs: nowMs + leaseTtlMs };
      this.active.set(workerId, internal);
      this.hadActive = true;

      // Project the leased capsule as an els tab in UnifiedWorkerRegistry.
      const tabWorker: UnifiedWorker = {
        id: paneId,
        kind: 'eln',
        title: `[${this.agentId}] ${shardKey} (${item.kind})`,
        host: host.name,
        place: { runtime: 'process', host: host.name },
        get state() { return internal.state; },
        stop: () => { internal.state = 'failed'; },
        onCompletion: (cb) => {
          internal.completeCb = cb;
          return { dispose: () => { internal.completeCb = null; } };
        },
      };
      this.elsRegistry.register(tabWorker);
      this.metrics.elsTabsOpened += 1;

      const hostUsed = (activeByHost.get(host.name) ?? 0) + 1;
      activeByHost.set(host.name, hostUsed);
      this.metrics.peakPerHost[host.name] = Math.max(this.metrics.peakPerHost[host.name] ?? 0, hostUsed);
      const nowParallel = liveWorkers.length + spawned.length + 1;
      if (nowParallel > this.metrics.peakParallel) this.metrics.peakParallel = nowParallel;

      this.events.push({
        atMs: nowMs,
        kind: 'leased',
        shardKey,
        capsuleId,
        workerId,
        host: host.name,
        generation: row.generation,
        workKind: item.kind,
      });
      spawned.push(lease);
    }

    this.checkScaledToZero(nowMs);
    return spawned;
  }

  /**
   * Commit a capsule's side-effect (sign / E4 attach / security verdict) through WorkerRegistryStore fencing.
   * Rejects stale-generation zombies, wrong owners, expired leases, and already-committed shards (0 double-signs).
   */
  commitLease(lease: LeasedCapsule, nowMs = this.nowFn(), sideEffect?: (leased: LeasedCapsule) => void): CommitResult {
    if (this.committedShards.has(lease.shardKey)) {
      this.metrics.doubleSignAttemptsBlocked += 1;
      this.events.push({
        atMs: nowMs,
        kind: 'commit-fenced',
        shardKey: lease.shardKey,
        capsuleId: lease.capsuleId,
        workerId: lease.workerId,
        generation: lease.generation,
        reason: 'already-committed',
      });
      return { ok: false, reason: 'already-committed' };
    }
    const row = this.registry.getWorker(lease.workerId);
    if (!row) {
      this.metrics.doubleSignAttemptsBlocked += 1;
      this.events.push({
        atMs: nowMs,
        kind: 'commit-fenced',
        shardKey: lease.shardKey,
        capsuleId: lease.capsuleId,
        workerId: lease.workerId,
        generation: lease.generation,
        reason: 'missing-lease',
      });
      return { ok: false, reason: 'missing-lease' };
    }
    if (row.generation !== lease.generation) {
      this.metrics.doubleSignAttemptsBlocked += 1;
      this.events.push({
        atMs: nowMs,
        kind: 'commit-fenced',
        shardKey: lease.shardKey,
        capsuleId: lease.capsuleId,
        workerId: lease.workerId,
        generation: lease.generation,
        reason: 'stale-generation',
      });
      return { ok: false, reason: 'stale-generation' };
    }
    if (row.owner !== lease.capsuleId) {
      this.metrics.doubleSignAttemptsBlocked += 1;
      this.events.push({
        atMs: nowMs,
        kind: 'commit-fenced',
        shardKey: lease.shardKey,
        capsuleId: lease.capsuleId,
        workerId: lease.workerId,
        generation: lease.generation,
        reason: 'wrong-owner',
      });
      return { ok: false, reason: 'wrong-owner' };
    }
    const liveExpiry = this.active.get(lease.workerId)?.expiresAtMs ?? lease.leaseExpiresAtMs;
    if (nowMs >= liveExpiry || row.actualState !== 'working') {
      this.metrics.doubleSignAttemptsBlocked += 1;
      this.events.push({
        atMs: nowMs,
        kind: 'commit-fenced',
        shardKey: lease.shardKey,
        capsuleId: lease.capsuleId,
        workerId: lease.workerId,
        generation: lease.generation,
        reason: 'lease-expired',
      });
      return { ok: false, reason: 'lease-expired' };
    }

    sideEffect?.(lease);
    this.committedShards.add(lease.shardKey);
    this.committedItems.add(lease.item.id);
    this.metrics.completedTotal += 1;
    if (lease.item.estDurationMs > 0 && nowMs > lease.startedAtMs) {
      this.durationRatios.push((nowMs - lease.startedAtMs) / lease.item.estDurationMs);
      if (this.durationRatios.length > 50) this.durationRatios.shift(); // not-policy: a rolling sample of the latest commits
    }
    this.metrics.completedByKind[lease.item.kind] += 1;

    this.registry.setActualState(lease.workerId, 'done');
    this.registry.deleteWorker(lease.workerId);

    const internal = this.active.get(lease.workerId);
    if (internal) {
      internal.state = 'done';
      this.closeElsTab(internal, 'done', null);
      this.active.delete(lease.workerId);
    }

    this.events.push({
      atMs: nowMs,
      kind: 'committed',
      shardKey: lease.shardKey,
      capsuleId: lease.capsuleId,
      workerId: lease.workerId,
      host: lease.host,
      generation: lease.generation,
      workKind: lease.item.kind,
    });
    this.checkScaledToZero(nowMs);
    return { ok: true, generation: lease.generation };
  }

  activeLeases(): readonly LeasedCapsule[] {
    return [...this.active.values()].map((e) => e.lease);
  }

  isCommitted(shardKey: string): boolean {
    return this.committedShards.has(shardKey);
  }

  queuedItems(): readonly ScaleWorkItem[] {
    return [...this.queue];
  }

  activeRegistryWorkers() {
    return this.registry.snapshot().workers.filter((w) => w.parent === this.agentId);
  }

  activeElsTabs() {
    return this.elsRegistry.list().filter((row) => row.state !== 'done' && row.state !== 'failed');
  }

  eventLog(): readonly ScaleOutEvent[] {
    return [...this.events];
  }

  /**
   * D9 (JUDGE-SCALE-OUT-WIRE): the dispatcher's own state as one JSON value — every live tick is a new process, so the queue,
   * the in-flight leases, the committed shards, the capsule counter, the open budget episode and the duration sample survive in
   * the table next to WorkerRegistryStore (saveScaleState · loadScaleState). The lease rows themselves stay in WorkerRegistryStore.
   */
  exportState(): ScaleOutState {
    return {
      v: 1,
      ...(this.lastDispatchPick ? { lastDispatchPick: this.lastDispatchPick } : {}),
      queue: [...this.queue],
      active: [...this.active.values()].filter((e) => e.state === 'working' || e.state === 'stalled').map((e) => ({ lease: e.lease, expiresAtMs: e.expiresAtMs, state: e.state })),
      committed: [...this.committedShards],
      missingScenes: Object.fromEntries(this.missingScenes),
      known: [...this.knownShards],
      capsuleSeq: this.capsuleSeq,
      budgetEpisodeOpen: this.budgetEpisodeOpen,
      durationRatios: [...this.durationRatios],
      cards: [...this.cards],
      attempts: Object.fromEntries(this.attempts),
      notBefore: Object.fromEntries(this.notBefore),
      parked: Object.fromEntries(this.parked),
    };
  }

  importState(st: ScaleOutState | null): void {
    if (!st || st.v !== 1) return;
    this.lastDispatchPick = st.lastDispatchPick;
    this.queue.splice(0, this.queue.length, ...st.queue);
    this.active.clear();
    for (const a of st.active) this.active.set(a.lease.workerId, { lease: a.lease, completeCb: null, state: a.state === 'stalled' ? 'stalled' : 'working', expiresAtMs: a.expiresAtMs });
    this.missingScenes.clear(); for (const [k, v] of Object.entries(st.missingScenes ?? {})) this.missingScenes.set(k, v);
    this.committedShards.clear(); for (const k of st.committed) this.committedShards.add(k);
    this.knownShards.clear(); for (const k of st.known) this.knownShards.add(k);
    this.capsuleSeq = Math.max(this.capsuleSeq, st.capsuleSeq);
    this.budgetEpisodeOpen = st.budgetEpisodeOpen;
    this.durationRatios.splice(0, this.durationRatios.length, ...st.durationRatios);
    this.cards.splice(0, this.cards.length, ...st.cards);
    this.attempts.clear(); for (const [k, v] of Object.entries(st.attempts ?? {})) this.attempts.set(k, v);
    this.notBefore.clear(); for (const [k, v] of Object.entries(st.notBefore ?? {})) this.notBefore.set(k, v);
    this.parked.clear(); for (const [k, v] of Object.entries(st.parked ?? {})) this.parked.set(k, v);
    this.hadActive = this.active.size > 0;
  }

  /** One status row for loop dump / last-scale.json: capsules · per host · queue age. */
  status(nowMs = this.nowFn()): ScaleOutStatus {
    const byHost: Record<string, number> = {};
    for (const e of this.active.values()) byHost[e.lease.host] = (byHost[e.lease.host] ?? 0) + 1;
    const oldest = this.queue.reduce((m, i) => Math.max(m, nowMs - i.enqueuedAtMs), 0);
    return { at: new Date(nowMs).toISOString(), agent: this.agentId, queued: this.queue.length, capsules: this.active.size, byHost,
      oldestQueueAgeMin: Math.round(oldest / MINUTE_MS * 10) / 10, targetMin: this.policy.queueAgeTargetMin, maxParallel: this.policy.maxParallel, cardsOwed: this.cards.length,
      parked: this.parked.size, backingOff: this.queue.filter((q) => (this.notBefore.get(q.id) ?? 0) > nowMs).length, breakerOpen: this.breakerProbe !== null };
  }

  /** Zero-drop audit: every unique enqueued shard is either completed, in-flight, or still queued. */
  droppedShardCount(): number {
    const accounted = new Set<string>(this.committedShards);
    for (const entry of this.active.values()) accounted.add(entry.lease.shardKey);
    for (const item of this.queue) accounted.add(shardKeyFor(this.policy.shardBy, item));
    for (const p of this.parked.values()) if (p.shardKey) accounted.add(p.shardKey); // parked = accounted (SCALE-POISON-PARK)
    let dropped = 0;
    for (const key of this.knownShards) if (!accounted.has(key)) dropped += 1;
    return dropped;
  }

  private closeElsTab(entry: InternalLease, outcome: WorkerCompletionOutcome, reason: string | null): void {
    entry.completeCb?.(outcome, reason);
  }

  private checkScaledToZero(nowMs: number): void {
    if (this.hadActive && this.queue.length === 0 && this.active.size === 0 && this.activeRegistryWorkers().length === 0) {
      this.hadActive = false;
      this.metrics.scaledToZeroCount += 1;
      this.events.push({ atMs: nowMs, kind: 'scaled-to-zero' });
    }
  }
}


export interface ScaleOutState {
  readonly lastDispatchPick?: {
    readonly at: string;
    readonly shardKey: string;
    readonly shardKeys?: readonly string[];
  };
  readonly v: 1;
  readonly queue: readonly ScaleWorkItem[];
  readonly active: ReadonlyArray<{ readonly lease: LeasedCapsule; readonly expiresAtMs: number; readonly state: 'working' | 'stalled' | 'done' | 'failed' }>;
  readonly committed: readonly string[];
  readonly missingScenes?: Readonly<Record<string, MissingScene>>;
  readonly known: readonly string[];
  readonly capsuleSeq: number;
  readonly budgetEpisodeOpen: boolean;
  readonly durationRatios: readonly number[];
  readonly cards: readonly ScaleL0Card[];
  /** SCALE-POISON-PARK (absent in older rows = empty) */
  readonly attempts?: Readonly<Record<string, { n: number; lastAtMs: number; reason: string; infra?: number }>>;
  readonly notBefore?: Readonly<Record<string, number>>;
  readonly parked?: Readonly<Record<string, { untilMs: number; atMs: number; reason: string; attempts: number; shardKey?: string }>>;
}

export interface ScaleOutStatus {
  readonly at: string;
  readonly agent: string;
  readonly queued: number;
  readonly capsules: number;
  readonly byHost: Readonly<Record<string, number>>;
  readonly oldestQueueAgeMin: number;
  readonly targetMin: number;
  readonly maxParallel: number;
  readonly cardsOwed: number;
  readonly parked?: number;
  readonly backingOff?: number;
  readonly breakerOpen?: boolean;
}

const STATE_TABLE = 'CREATE TABLE IF NOT EXISTS scale_out_state (agent_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL)';

/** D9: the dispatcher state table beside WorkerRegistryStore's own tables (the same SQLite file · no second ledger). */
export function loadScaleState(registry: WorkerRegistryStore, agentId: string): ScaleOutState | null {
  registry.db.run(STATE_TABLE);
  const row = registry.db.query('SELECT state_json FROM scale_out_state WHERE agent_id = ?').get(agentId) as { state_json: string } | null;
  if (!row) return null;
  try { return JSON.parse(row.state_json) as ScaleOutState; } catch { return null; }
}

export function saveScaleState(registry: WorkerRegistryStore, agentId: string, st: ScaleOutState, now = new Date()): void {
  registry.db.run(STATE_TABLE);
  registry.db.query('INSERT INTO scale_out_state (agent_id, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at')
    .run(agentId, JSON.stringify(st), now.toISOString());
}
