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
    | 'scaled-to-zero';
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
  return Math.max(1, Math.min(hardCap, needed));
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
      if (this.committedShards.has(key) || this.active.has(workerId) || alreadyQueued) {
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
        // Re-insert at front so retried item finishes inside queue_age_target_min.
        this.queue.unshift(entry.lease.item);
        requeued.push(entry.lease.item);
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
      totalHostSlots: totalHostLimit,
      nowMs,
      durationRatio: this.durationRatio(),
    });
    const toSpawn = Math.min(Math.max(0, desired - liveWorkers.length), totalHostRoom, this.queue.length);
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
      let idx = -1; let lane: string | null | undefined;
      for (let k = 0; k < this.queue.length; k++) {
        const cand = this.queue[k]!;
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
      queue: [...this.queue],
      active: [...this.active.values()].filter((e) => e.state === 'working' || e.state === 'stalled').map((e) => ({ lease: e.lease, expiresAtMs: e.expiresAtMs, state: e.state })),
      committed: [...this.committedShards],
      known: [...this.knownShards],
      capsuleSeq: this.capsuleSeq,
      budgetEpisodeOpen: this.budgetEpisodeOpen,
      durationRatios: [...this.durationRatios],
      cards: [...this.cards],
    };
  }

  importState(st: ScaleOutState | null): void {
    if (!st || st.v !== 1) return;
    this.queue.splice(0, this.queue.length, ...st.queue);
    this.active.clear();
    for (const a of st.active) this.active.set(a.lease.workerId, { lease: a.lease, completeCb: null, state: a.state === 'stalled' ? 'stalled' : 'working', expiresAtMs: a.expiresAtMs });
    this.committedShards.clear(); for (const k of st.committed) this.committedShards.add(k);
    this.knownShards.clear(); for (const k of st.known) this.knownShards.add(k);
    this.capsuleSeq = Math.max(this.capsuleSeq, st.capsuleSeq);
    this.budgetEpisodeOpen = st.budgetEpisodeOpen;
    this.durationRatios.splice(0, this.durationRatios.length, ...st.durationRatios);
    this.cards.splice(0, this.cards.length, ...st.cards);
    this.hadActive = this.active.size > 0;
  }

  /** One status row for loop dump / last-scale.json: capsules · per host · queue age. */
  status(nowMs = this.nowFn()): ScaleOutStatus {
    const byHost: Record<string, number> = {};
    for (const e of this.active.values()) byHost[e.lease.host] = (byHost[e.lease.host] ?? 0) + 1;
    const oldest = this.queue.reduce((m, i) => Math.max(m, nowMs - i.enqueuedAtMs), 0);
    return { at: new Date(nowMs).toISOString(), agent: this.agentId, queued: this.queue.length, capsules: this.active.size, byHost,
      oldestQueueAgeMin: Math.round(oldest / MINUTE_MS * 10) / 10, targetMin: this.policy.queueAgeTargetMin, maxParallel: this.policy.maxParallel, cardsOwed: this.cards.length };
  }

  /** Zero-drop audit: every unique enqueued shard is either completed, in-flight, or still queued. */
  droppedShardCount(): number {
    const accounted = new Set<string>(this.committedShards);
    for (const entry of this.active.values()) accounted.add(entry.lease.shardKey);
    for (const item of this.queue) accounted.add(shardKeyFor(this.policy.shardBy, item));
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
  readonly v: 1;
  readonly queue: readonly ScaleWorkItem[];
  readonly active: ReadonlyArray<{ readonly lease: LeasedCapsule; readonly expiresAtMs: number; readonly state: 'working' | 'stalled' | 'done' | 'failed' }>;
  readonly committed: readonly string[];
  readonly known: readonly string[];
  readonly capsuleSeq: number;
  readonly budgetEpisodeOpen: boolean;
  readonly durationRatios: readonly number[];
  readonly cards: readonly ScaleL0Card[];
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
