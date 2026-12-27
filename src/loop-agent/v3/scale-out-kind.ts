// LOOP-AGENT-SCALE-OUT — shared v3 executor kind (`loop-scale-out.dispatch`).
// Binds ANY CompiledAgent whose `agent.yaml` declares `scale:` to `ScaleOutExecutor` (0 per-agent TS).
import type { CompiledAgent } from './agent-yaml.js';
import {
  ScaleOutExecutor,
  type GuardianBudgetGate,
  type LeasedCapsule,
  type ScaleHostCapacity,
  type ScaleWorkItem,
} from '../../kit/loop-scale-out/index.js';
import type { UnifiedWorkerRegistry } from '../../els/worker-registry.js';
import type { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';

export interface ScaleOutKindDeps {
  readonly registry: WorkerRegistryStore;
  readonly elsRegistry?: UnifiedWorkerRegistry;
  readonly now?: () => number;
}

/** Instantiate the shared scale-out executor directly from any compiled agent.yaml `scale:` block. */
export function createAgentScaleOutExecutor(agent: CompiledAgent, deps: ScaleOutKindDeps): ScaleOutExecutor {
  if (!agent.scale) {
    throw new Error(`agent ${agent.id} has no scale: policy in agent.yaml`);
  }
  return new ScaleOutExecutor({
    agentId: agent.id,
    policy: agent.scale,
    registry: deps.registry,
    ...(deps.elsRegistry ? { elsRegistry: deps.elsRegistry } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
}

export {
  buildCapsuleDoorInvocation,
  createFileCapsuleSignSink,
  createLiveCapsuleDoorRunner,
  executeLeasedCapsule,
  executeLeasedCapsules,
  resolveCapsuleSupplyRoute,
  type CapsuleBatchResult,
  type CapsuleDoorBuilderOpts,
  type CapsuleDoorInvocation,
  type CapsuleDoorKind,
  type CapsuleDoorOutcome,
  type CapsuleDoorRunner,
  type CapsuleReceipt,
  type CapsuleSignSink,
  type CapsuleSupplyLaneSpec,
  type CapsuleSupplyPlan,
} from '../../kit/loop-scale-out/capsule-executor.js';

/** Run one shared scale-out dispatch tick (enqueue new items → reap dead capsules → acquire bounded leases). */
export function runScaleOutDispatchTick(
  executor: ScaleOutExecutor,
  input: {
    /** the body's snapshot · null = unreadable this wake (nothing reconciled) · undefined = no source (sim / legacy callers) */
    readonly requestLease?: boolean;
    readonly incoming?: readonly ScaleWorkItem[] | null;
    readonly hosts: readonly ScaleHostCapacity[];
    readonly budgetGate: GuardianBudgetGate;
    readonly nowMs?: number;
    /** SCALE-POISON-PARK: drop queued items the snapshot no longer lists (merged · closed · head moved · cell gone) */
    readonly reconcile?: boolean;
    /** SCALE-POISON-PARK breaker: max new capsules this tick while open · null/undefined = closed */
    readonly breakerProbe?: number | null;
    /** SCALE-HEAD-GATE: items to keep (open PR at the same head) — applied to the persisted queue too · null = no gate */
    readonly keep?: ((item: ScaleWorkItem) => boolean) | null;
  },
): readonly LeasedCapsule[] {
  // reap first: an expired lease's item re-enters the queue BEFORE the source check, so a withdrawn item is not re-run (terra r1)
  executor.reapExpired(input.nowMs);
  if (input.reconcile && input.incoming !== undefined) executor.reconcileQueue(input.incoming, input.nowMs);
  executor.setBreaker(input.breakerProbe ?? null);
  if (input.incoming?.length) executor.enqueue(input.incoming, input.nowMs);
  if (input.keep) executor.pruneQueue(input.keep, input.nowMs); // after enqueue: new arrivals and the persisted queue alike
  return executor.dispatchTick({
    requestLease: input.requestLease ?? false,
    hosts: input.hosts,
    budgetGate: input.budgetGate,
    ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
  });
}
