// GATE-POOL-CAPACITY-TRUTH (0.3.32 run a901a630):
// Configured gate pool capacities (e.g. msb1:24) can exceed a node's true allocatable CPU
// budget (e.g. 30 CPU free / 2 CPU per Pod = 15 Pods), causing excess shards to stall Pending
// with `Insufficient cpu` instead of overflowing to secondary host pools (e.g. aws1).
//
// This module computes each pool member's true CPU-bounded shard capacity from observed node
// allocatable/free CPU and plans automatic overflow onto remaining host pools.
import type { PodPoolMember } from '../task-orchestrator/surfaces/pod-pool.js';

export interface GateMemberCpuReading {
  readonly context: string;
  /** Per-node free allocatable CPU (allocatable - bound non-terminal Pod requests) in millicores. */
  readonly cpuFreeByNodeMillicores?: readonly number[] | null;
  /** Total schedulable (Ready, untainted, uncordoned) node allocatable CPU in millicores. */
  readonly schedulableCpuMillicores?: number | null;
  /** Total cluster allocatable CPU in millicores (secondary fallback). */
  readonly allocatableCpuMillicores?: number | null;
}

export type GateCpuCapacityBasis = 'node-free-cpu' | 'schedulable-cpu' | 'allocatable-cpu' | 'unmeasured';

export interface GatePoolMemberCapacityTruth {
  readonly context: string;
  readonly sshHost?: string;
  readonly configuredCapacity: number;
  readonly cpuDerivedCapacity: number | null;
  readonly effectiveCapacity: number;
  readonly clampedByCpu: boolean;
  readonly basis: GateCpuCapacityBasis;
}

export interface GatePoolCapacityPlan {
  readonly podCpuRequestMillicores: number;
  readonly members: readonly PodPoolMember[];
  readonly memberTruths: readonly GatePoolMemberCapacityTruth[];
  readonly totalConfiguredCapacity: number;
  readonly totalEffectiveCapacity: number;
  /** Planned shards routed to each member in pool priority order (primary fills first, excess spills to secondary hosts). */
  readonly allocationByContext: Readonly<Record<string, number>>;
  /** Excess shards beyond the primary member's CPU-bounded capacity that spilled to secondary host pools. */
  readonly overflowShardsByContext: Readonly<Record<string, number>>;
  /** Shards that still exceed total effective pool capacity (queued until a slot finishes). */
  readonly unplacedShards: number;
}

/**
 * Compute how many gate shard Pods of `podCpuRequestMillicores` can physically fit on a pool member
 * based on measured node CPU truth. Uses per-node bin-packing (`cpuFreeByNodeMillicores`) first so
 * fragmented free cores across nodes are never over-counted.
 */
export function computeCpuBoundedMemberSlots(
  reading: GateMemberCpuReading | undefined,
  podCpuRequestMillicores: number,
): { slots: number | null; basis: GateCpuCapacityBasis } {
  if (!reading || !Number.isFinite(podCpuRequestMillicores) || podCpuRequestMillicores <= 0) {
    return { slots: null, basis: 'unmeasured' };
  }
  if (Array.isArray(reading.cpuFreeByNodeMillicores) && reading.cpuFreeByNodeMillicores.length > 0) {
    let slots = 0;
    for (const freeMillis of reading.cpuFreeByNodeMillicores) {
      if (typeof freeMillis === 'number' && Number.isFinite(freeMillis) && freeMillis > 0) {
        slots += Math.floor(freeMillis / podCpuRequestMillicores);
      }
    }
    return { slots, basis: 'node-free-cpu' };
  }
  if (typeof reading.schedulableCpuMillicores === 'number'
    && Number.isFinite(reading.schedulableCpuMillicores)
    && reading.schedulableCpuMillicores >= 0) {
    return {
      slots: Math.floor(reading.schedulableCpuMillicores / podCpuRequestMillicores),
      basis: 'schedulable-cpu',
    };
  }
  if (typeof reading.allocatableCpuMillicores === 'number'
    && Number.isFinite(reading.allocatableCpuMillicores)
    && reading.allocatableCpuMillicores >= 0) {
    return {
      slots: Math.floor(reading.allocatableCpuMillicores / podCpuRequestMillicores),
      basis: 'allocatable-cpu',
    };
  }
  return { slots: null, basis: 'unmeasured' };
}

/**
 * Clamp each pool member's capacity to its node allocatable CPU truth and compute priority-order
 * overflow distribution across host pools (e.g. msb1 clamped 24→15, 7 excess shards overflow to aws1).
 */
export function resolveGatePoolCapacityTruth(input: {
  readonly members: readonly PodPoolMember[];
  readonly readings: readonly GateMemberCpuReading[];
  readonly podCpuRequestMillicores: number;
  readonly plannedShards?: number;
}): GatePoolCapacityPlan {
  const byContext = new Map<string, GateMemberCpuReading>();
  for (const reading of input.readings) byContext.set(reading.context, reading);

  const memberTruths: GatePoolMemberCapacityTruth[] = [];
  const effectiveMembers: PodPoolMember[] = [];
  let totalConfiguredCapacity = 0;
  let totalEffectiveCapacity = 0;

  for (const member of input.members) {
    const configured = Math.max(0, member.capacity);
    totalConfiguredCapacity += configured;
    const measured = computeCpuBoundedMemberSlots(byContext.get(member.context), input.podCpuRequestMillicores);
    const effective = measured.slots === null ? configured : Math.min(configured, measured.slots);
    totalEffectiveCapacity += effective;
    memberTruths.push({
      context: member.context,
      ...(member.sshHost ? { sshHost: member.sshHost } : {}),
      configuredCapacity: configured,
      cpuDerivedCapacity: measured.slots,
      effectiveCapacity: effective,
      clampedByCpu: measured.slots !== null && effective < configured,
      basis: measured.basis,
    });
    effectiveMembers.push(effective === member.capacity ? member : { ...member, capacity: effective });
  }

  let remaining = Math.max(0, Math.floor(input.plannedShards ?? 0));
  const allocationByContext: Record<string, number> = {};
  const overflowShardsByContext: Record<string, number> = {};
  for (const [index, member] of effectiveMembers.entries()) {
    const assigned = Math.min(remaining, Math.max(0, member.capacity));
    allocationByContext[member.context] = assigned;
    if (index > 0 && assigned > 0) overflowShardsByContext[member.context] = assigned;
    remaining -= assigned;
  }

  return {
    podCpuRequestMillicores: input.podCpuRequestMillicores,
    members: effectiveMembers,
    memberTruths,
    totalConfiguredCapacity,
    totalEffectiveCapacity,
    allocationByContext,
    overflowShardsByContext,
    unplacedShards: remaining,
  };
}
