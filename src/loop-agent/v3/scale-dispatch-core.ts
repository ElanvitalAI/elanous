import {
  loadScaleState,
  saveScaleState,
  type GuardianBudgetGate,
  type LeasedCapsule,
  type ScaleHostCapacity,
  type ScaleL0Card,
  type ScaleOutStatus,
  type ScaleSupplyLane,
  type ScaleWorkItem,
  type ScaleWorkKind,
} from '../../kit/loop-scale-out/index.js';
import {
  executeLeasedCapsules,
  type CapsuleDoorBuilderOpts,
  type CapsuleDoorRunner,
  type CapsuleReceipt,
  type CapsuleSignSink,
} from '../../kit/loop-scale-out/capsule-executor.js';
import type { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import type { MissingScene } from '../../kit/jud-loop-e4/scene-missing.js';
import type { CompiledAgent } from './agent-yaml.js';
import { createAgentScaleOutExecutor, runScaleOutDispatchTick } from './scale-out-kind.js';

export interface ScaleDispatchDeps {
  readonly agent: CompiledAgent;
  readonly registry: WorkerRegistryStore;
  readonly nowMs: number;
  /** waiting work now (the queue snapshot of the agent's own body) — items already queued / leased / committed coalesce */
  incoming(): readonly ScaleWorkItem[] | null;
  /** Current board owner, read when considering a queued item for a lease. */
  cellOwner?(cell: string): string | null;
  /** SCALE-POISON-PARK: reconcile the persisted queue with incoming() (only when it returned a snapshot, not null) */
  readonly reconcile?: boolean;
  /** SCALE-POISON-PARK breaker: max new capsules this wake (null = closed) — the live dep reads capsule_success_ratio_min */
  breakerProbe?(): number | null;
  /** SCALE-HEAD-GATE: keep-predicate over the whole queue (open PR at the same head) · null = no fresh snapshot */
  keepItem?(): ((item: ScaleWorkItem) => boolean) | null;
  /** the guardian's live host facts (freeSlots = live free count · our capsules already in it) */
  hosts(): readonly ScaleHostCapacity[];
  readonly budgetGate: GuardianBudgetGate;
  /** the guardian's LLM supply plan · null = no lane bound */
  supplyLanes(): readonly ScaleSupplyLane[] | null;
  /** per-kind concurrent caps (security-review ← review slot cap − the review loop's in-flight reviews) */
  kindCaps(): Partial<Record<ScaleWorkKind, number>>;
  postCard(card: ScaleL0Card): void;
}

export function guardianBudgetGate(readRefusal: () => string | null): GuardianBudgetGate {
  let refusal: string | null;
  try { refusal = readRefusal(); } catch { refusal = 'guardian-budget: unavailable'; }
  return { authorize: () => refusal ? { ok: false as const, reason: refusal } : { ok: true as const } };
}

export interface ScaleDispatchResult {
  readonly assignedShard?: string;
  readonly notExecutedReason?: string;
  readonly sourceUnavailable?: boolean;
  readonly budgetRefusal?: string;
  readonly status: ScaleOutStatus;
  readonly leased: number;
  readonly hostsRegistered: readonly string[];
  readonly cards: number;
}

export interface ScaleDispatchExecuteDeps extends ScaleDispatchDeps {
  /** Only a stamped pick can request a lease beyond routine demand. */
  readonly pickAt?: string;
  readonly scenes?: { present(path: string): boolean; supply(row: MissingScene): void };
  readonly runner: CapsuleDoorRunner;
  readonly signSink: CapsuleSignSink;
  readonly doorOpts?: CapsuleDoorBuilderOpts;
  readonly renewIntervalMs?: number;
  readonly ledgerPath?: string;
  readonly now?: () => number;
  /** Called right after active leases and lastDispatchPick are persisted, before remote execution starts. */
  readonly afterLeaseSave?: () => void;
}

export interface ScaleDispatchExecuteResult extends ScaleDispatchResult {
  readonly reassignments: number;
  readonly executed: readonly CapsuleReceipt[];
  readonly signed: number;
  readonly fenced: number;
  readonly failed: number;
  readonly peakConcurrent: number;
  readonly renewals: number;
}

/** Apply the board boundary to new and persisted queued items before acquiring leases. */
function dispatchKeep(d: ScaleDispatchDeps): ((item: ScaleWorkItem) => boolean) | null {
  const keep = d.keepItem?.() ?? null;
  if (d.agent.policies.scope_assignments !== 1) return keep;
  return item => Boolean(d.agent.space) && (keep?.(item) ?? true) && d.cellOwner?.(item.cell) === d.agent.space;
}

/** One dispatch wake: load state → register hosts → enqueue → reap ⊕ lease → cards → save. */
export function scaleDispatchOnce(d: ScaleDispatchDeps): ScaleDispatchResult {
  const ex = createAgentScaleOutExecutor(d.agent, { registry: d.registry, now: () => d.nowMs });
  ex.importState(loadScaleState(d.registry, d.agent.id));
  const hosts = d.hosts();
  // worker_hosts is the canonical host registry — a lease on an unregistered host is refused («unknown host»)
  const hostsRegistered: string[] = [];
  for (const h of hosts) if (!d.registry.getHost(h.name)) { d.registry.upsertHost({ name: h.name }); hostsRegistered.push(h.name); }
  ex.setLanes(d.supplyLanes());
  for (const [k, n] of Object.entries(d.kindCaps())) ex.setKindCap(k as ScaleWorkKind, n ?? null);
  const leased = runScaleOutDispatchTick(ex, { incoming: d.incoming(), hosts, budgetGate: d.budgetGate, nowMs: d.nowMs, ...(d.reconcile ? { reconcile: true } : {}), breakerProbe: d.breakerProbe?.() ?? null, keep: dispatchKeep(d) }).length;
  const cards = ex.drainL0Cards();
  for (const c of cards) d.postCard(c);
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(d.nowMs));
  return { status: ex.status(d.nowMs), leased, hostsRegistered, cards: cards.length };
}

async function runBatch(
  ex: ReturnType<typeof createAgentScaleOutExecutor>,
  leases: readonly LeasedCapsule[],
  d: ScaleDispatchExecuteDeps,
  lanes: readonly ScaleSupplyLane[] | null,
  clock: () => number,
) {
  if (d.scenes) ex.refreshScenes(d.scenes);
  const doorOpts: CapsuleDoorBuilderOpts = {
    ...(d.doorOpts ?? {}),
    ...(lanes && !d.doorOpts?.supplyPlan ? { supplyPlan: { lanes } } : {}),
  };
  const batch = await executeLeasedCapsules({
    executor: ex,
    leases,
    runner: d.runner,
    signSink: d.signSink,
    doorOpts,
    ...(d.renewIntervalMs !== undefined ? { renewIntervalMs: d.renewIntervalMs } : {}),
    ...(d.ledgerPath ? { ledgerPath: d.ledgerPath } : {}),
    now: clock,
  });
  const endMs = clock();
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(endMs));
  // Persist the hold before delivery. appendOnce makes a crash before the acknowledgement harmless.
  if (d.scenes && batch.receipts.some(r => r.commitReason === 'scene-missing')) {
    ex.refreshScenes(d.scenes);
    saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(endMs));
  }
  return { batch, endMs };
}

function uncommittedPickReasons(
  shards: readonly string[],
  ex: ReturnType<typeof createAgentScaleOutExecutor>,
  receipts: readonly CapsuleReceipt[],
  verb: 'Saved dispatch pick' | 'Dispatch pick',
): string | undefined {
  const reasons: string[] = [];
  for (const shard of shards) {
    if (ex.isCommitted(shard)) continue;
    const failed = receipts.find(r => r.shardKey === shard && !r.committed);
    reasons.push(
      failed
        ? `${verb} ${shard} failed to execute (${failed.doorOutcome.reason ?? failed.commitReason ?? 'not committed'})`
        : `${verb} ${shard} was not executed (lease expired or not active)`,
    );
  }
  return reasons.length > 0 ? reasons.join('; ') : undefined;
}

/**
 * CAPSULE-EXECUTOR: full scale-out wake — plan ⊕ lease → persist active leases → execute all leased capsules
 * concurrently through existing remote doors with D1 renewal and generation-fenced signing → persist final state.
 */
export async function scaleDispatchAndExecute(d: ScaleDispatchExecuteDeps): Promise<ScaleDispatchExecuteResult> {
  const clock = d.now ?? (() => d.nowMs);
  const ex = createAgentScaleOutExecutor(d.agent, { registry: d.registry, now: clock });
  ex.importState(loadScaleState(d.registry, d.agent.id));
  // An interrupted wake with the same pick stamp: resume all unexecuted active leases, or report if already committed vs lost.
  if (d.pickAt && ex.lastDispatchPick?.at === d.pickAt) {
    const savedShard = ex.lastDispatchPick.shardKey;
    const savedShards = ex.lastDispatchPick.shardKeys ?? [savedShard];
    const reaped = ex.reapExpired(clock());
    const pendingLeases = ex.activeLeases().filter(l => savedShards.includes(l.shardKey) && !ex.isCommitted(l.shardKey));
    const trackedShards = savedShards;
    if (pendingLeases.length > 0) {
      const lanes = d.supplyLanes();
      ex.setLanes(lanes);
      const { batch, endMs } = await runBatch(ex, pendingLeases, d, lanes, clock);
      const notExecutedReason = uncommittedPickReasons(trackedShards, ex, batch.receipts, 'Saved dispatch pick');
      return {
        ...(!notExecutedReason ? { assignedShard: savedShard } : { notExecutedReason }),
        status: ex.status(endMs),
        reassignments: ex.metrics.reassignedCount,
        leased: 0,
        hostsRegistered: [],
        cards: 0,
        executed: batch.receipts,
        signed: batch.signed,
        fenced: batch.fenced,
        failed: batch.failed,
        peakConcurrent: batch.peakConcurrent,
        renewals: batch.renewals,
      };
    }
    if (reaped.length > 0 || ex.metrics.reassignedCount > 0) {
      saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(clock()));
    }
    const notExecutedReason = uncommittedPickReasons(trackedShards, ex, [], 'Saved dispatch pick');
    return {
      ...(!notExecutedReason ? { assignedShard: savedShard } : { notExecutedReason }),
      status: ex.status(clock()),
      reassignments: ex.metrics.reassignedCount,
      leased: 0,
      hostsRegistered: [],
      cards: 0,
      executed: [],
      signed: 0,
      fenced: 0,
      failed: 0,
      peakConcurrent: 0,
      renewals: 0,
    };
  }
  const hosts = d.hosts();
  const hostsRegistered: string[] = [];
  for (const h of hosts) if (!d.registry.getHost(h.name)) { d.registry.upsertHost({ name: h.name }); hostsRegistered.push(h.name); }
  if (d.scenes) ex.refreshScenes(d.scenes);
  const lanes = d.supplyLanes();
  ex.setLanes(lanes);
  for (const [k, n] of Object.entries(d.kindCaps())) ex.setKindCap(k as ScaleWorkKind, n ?? null);
  const incoming = d.incoming();
  const leasedCapsules = runScaleOutDispatchTick(ex, { requestLease: !!d.pickAt, incoming, hosts, budgetGate: d.budgetGate, nowMs: clock(), ...(d.reconcile ? { reconcile: true } : {}), breakerProbe: d.breakerProbe?.() ?? null, keep: dispatchKeep(d) });
  const cards = ex.drainL0Cards();
  for (const c of cards) d.postCard(c);
  const assignedShard = leasedCapsules[0]?.shardKey;
  const leasedShards = leasedCapsules.map(l => l.shardKey);
  if (d.pickAt && assignedShard) {
    ex.lastDispatchPick = {
      at: d.pickAt,
      shardKey: assignedShard,
      ...(leasedShards.length > 1 ? { shardKeys: leasedShards } : {}),
    };
  }
  // Persist active leases before launching remote doors so concurrent wakes observe the leased shards.
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(clock()));
  d.afterLeaseSave?.();

  const { batch, endMs } = await runBatch(ex, leasedCapsules, d, lanes, clock);
  const notExecutedReason = d.pickAt && leasedShards.length > 0
    ? uncommittedPickReasons(leasedShards, ex, batch.receipts, 'Dispatch pick')
    : undefined;
  return {
    status: ex.status(endMs),
    leased: leasedCapsules.length,
    ...(d.pickAt && assignedShard && !notExecutedReason ? { assignedShard } : {}),
    ...(notExecutedReason ? { notExecutedReason } : {}),
    ...(incoming === null ? { sourceUnavailable: true } : {}),
    reassignments: ex.metrics.reassignedCount,
    hostsRegistered,
    cards: cards.length,
    // Cards deduplicate across wakes. The executor's event log covers this wake only.
    ...(ex.metrics.budgetRefusedCount ? { budgetRefusal: ex.eventLog().find(e => e.kind === 'budget-refused')?.reason } : {}),
    executed: batch.receipts,
    signed: batch.signed,
    fenced: batch.fenced,
    failed: batch.failed,
    peakConcurrent: batch.peakConcurrent,
    renewals: batch.renewals,
  };
}
