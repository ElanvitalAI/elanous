import {
  loadScaleState,
  saveScaleState,
  type GuardianBudgetGate,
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

export interface ScaleDispatchResult { readonly status: ScaleOutStatus; readonly leased: number; readonly hostsRegistered: readonly string[]; readonly cards: number }

export interface ScaleDispatchExecuteDeps extends ScaleDispatchDeps {
  readonly scenes?: { present(path: string): boolean; supply(row: MissingScene): void };
  readonly runner: CapsuleDoorRunner;
  readonly signSink: CapsuleSignSink;
  readonly doorOpts?: CapsuleDoorBuilderOpts;
  readonly renewIntervalMs?: number;
  readonly ledgerPath?: string;
  readonly now?: () => number;
}

export interface ScaleDispatchExecuteResult extends ScaleDispatchResult {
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

/**
 * CAPSULE-EXECUTOR: full scale-out wake — plan ⊕ lease → persist active leases → execute all leased capsules
 * concurrently through existing remote doors with D1 renewal and generation-fenced signing → persist final state.
 */
export async function scaleDispatchAndExecute(d: ScaleDispatchExecuteDeps): Promise<ScaleDispatchExecuteResult> {
  const clock = d.now ?? (() => d.nowMs);
  const ex = createAgentScaleOutExecutor(d.agent, { registry: d.registry, now: clock });
  ex.importState(loadScaleState(d.registry, d.agent.id));
  const hosts = d.hosts();
  const hostsRegistered: string[] = [];
  for (const h of hosts) if (!d.registry.getHost(h.name)) { d.registry.upsertHost({ name: h.name }); hostsRegistered.push(h.name); }
  if (d.scenes) ex.refreshScenes(d.scenes);
  const lanes = d.supplyLanes();
  ex.setLanes(lanes);
  for (const [k, n] of Object.entries(d.kindCaps())) ex.setKindCap(k as ScaleWorkKind, n ?? null);
  const leasedCapsules = runScaleOutDispatchTick(ex, { incoming: d.incoming(), hosts, budgetGate: d.budgetGate, nowMs: clock(), ...(d.reconcile ? { reconcile: true } : {}), breakerProbe: d.breakerProbe?.() ?? null, keep: dispatchKeep(d) });
  const cards = ex.drainL0Cards();
  for (const c of cards) d.postCard(c);
  // Persist active leases before launching remote doors so concurrent wakes observe the leased shards.
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(clock()));

  const doorOpts: CapsuleDoorBuilderOpts = {
    ...(d.doorOpts ?? {}),
    ...(lanes && !d.doorOpts?.supplyPlan ? { supplyPlan: { lanes } } : {}),
  };
  const batch = await executeLeasedCapsules({
    executor: ex,
    leases: leasedCapsules,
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
  return {
    status: ex.status(endMs),
    leased: leasedCapsules.length,
    hostsRegistered,
    cards: cards.length,
    executed: batch.receipts,
    signed: batch.signed,
    fenced: batch.fenced,
    failed: batch.failed,
    peakConcurrent: batch.peakConcurrent,
    renewals: batch.renewals,
  };
}
