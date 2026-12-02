// GATE-POOL-CAPACITY-TRUTH — reproduces 0.3.32 run a901a630 (msb1 configured 24 vs actual 15 at 2 CPU/Pod,
// 7 Pending Insufficient cpu) and verifies allocatable-CPU clamping + automatic overflow to secondary host pool (aws1).
import { describe, expect, test } from 'bun:test';
import { PodPoolScheduler, parsePodPool } from '../task-orchestrator/surfaces/pod-pool.js';
import { computeCpuBoundedMemberSlots, resolveGatePoolCapacityTruth } from './gate-pool-capacity.js';

describe('GATE-POOL-CAPACITY-TRUTH: node allocatable CPU clamping and multi-host overflow', () => {
  test('reproduces a901a630: clamps msb1 from configured 24 to 15 (30k free mCPU / 2k per Pod) and overflows 7 excess shards to aws1', async () => {
    const members = parsePodPool('pool-msb1@msb1:24,pool-aws1@aws1:12');
    const plan = resolveGatePoolCapacityTruth({
      members,
      podCpuRequestMillicores: 2_000, // 출처: #39519 a901a630 Pod≈2CPU request
      plannedShards: 22, // 출처: #39519 a901a630 15 running + 7 pending
      readings: [
        // msb1: 32 cores allocatable, ~2 cores reserved by system/side pods → 30,000m free = 15 Pods max
        { context: 'pool-msb1', cpuFreeByNodeMillicores: [30_000], schedulableCpuMillicores: 32_000, allocatableCpuMillicores: 32_000 }, // 출처: #39519 msb1 32c / 30c free
        // aws1: 24,000m free = 12 Pods max
        { context: 'pool-aws1', cpuFreeByNodeMillicores: [24_000], schedulableCpuMillicores: 24_000, allocatableCpuMillicores: 24_000 }, // 출처: #39519 aws1 secondary pool
      ],
    });

    expect(plan.totalConfiguredCapacity).toBe(36); // 출처: #39519 24 + 12 configured
    expect(plan.totalEffectiveCapacity).toBe(27); // 출처: #39519 15 + 12 true CPU-bounded
    expect(plan.memberTruths).toEqual([
      {
        context: 'pool-msb1',
        sshHost: 'msb1',
        configuredCapacity: 24, // 출처: #39519 configured msb1 cap
        cpuDerivedCapacity: 15, // 출처: #39519 floor(30000 / 2000)
        effectiveCapacity: 15, // 출처: #39519 clamped to true CPU fit
        clampedByCpu: true,
        basis: 'node-free-cpu',
      },
      {
        context: 'pool-aws1',
        sshHost: 'aws1',
        configuredCapacity: 12, // 출처: #39519 configured aws1 cap
        cpuDerivedCapacity: 12, // 출처: #39519 floor(24000 / 2000)
        effectiveCapacity: 12, // 출처: #39519 fits within aws1 CPU
        clampedByCpu: false,
        basis: 'node-free-cpu',
      },
    ]);
    expect(plan.allocationByContext).toEqual({ 'pool-msb1': 15, 'pool-aws1': 7 }); // 출처: #39519 15 primary + 7 overflow
    expect(plan.overflowShardsByContext).toEqual({ 'pool-aws1': 7 }); // 출처: #39519 7 excess overflow to aws1
    expect(plan.unplacedShards).toBe(0);

    // Feed the CPU-clamped members directly into the real PodPoolScheduler (selfCapped gate mode)
    // and verify 22 concurrent shard acquires place at most 15 on msb1 and spill the remaining 7 to aws1.
    const scheduler = new PodPoolScheduler(plan.members, {
      status: () => ({
        recommended: 27, // 출처: #39519 total effective slots
        limitedBy: null,
        reason: null,
        capacitySlots: 27, // 출처: #39519 total effective slots
        memorySlots: 27, // 출처: #39519 memory headroom
        placeableSlots: 27, // 출처: #39519 placeable slots
        accountSlots: null,
        running: 0,
        pending: 0,
      }),
    });
    const placed: Record<string, number> = { 'pool-msb1': 0, 'pool-aws1': 0 };
    for (let i = 0; i < 22; i++) { // 출처: #39519 22 shards scheduled concurrently
      const picked = await scheduler.tryAcquire(undefined, undefined, { selfCapped: true, gate: true });
      expect(picked).not.toBeNull();
      placed[picked!.context] = (placed[picked!.context] ?? 0) + 1;
    }
    expect(placed['pool-msb1']).toBeLessThanOrEqual(15); // 출처: #39519 never exceeds msb1 CPU truth (0 Insufficient cpu)
    expect(placed['pool-aws1']).toBeGreaterThanOrEqual(7); // 출처: #39519 excess overflows to aws1
    expect(placed['pool-msb1']! + placed['pool-aws1']!).toBe(22); // 출처: #39519 all 22 shards placed
  });

  test('bin-packs per-node free CPU accurately and falls back cleanly to configured cap when unmeasured', () => {
    // Two nodes each with 1,500m free cannot fit a single 2,000m Pod (0, not floor(3000/2000)=1).
    expect(computeCpuBoundedMemberSlots(
      { context: 'pool-frag', cpuFreeByNodeMillicores: [1_500, 1_500] }, // 출처: #39519 fragmented CPU bin-pack check
      2_000, // 출처: #39519 2 CPU request
    )).toEqual({ slots: 0, basis: 'node-free-cpu' });

    // Unmeasured node falls back conservatively to configured capacity.
    const members = parsePodPool('pool-msb1@msb1:12');
    const plan = resolveGatePoolCapacityTruth({
      members,
      podCpuRequestMillicores: 2_000, // 출처: #39519 2 CPU request
      plannedShards: 12, // 출처: #39519 full pool shards
      readings: [{ context: 'pool-msb1', cpuFreeByNodeMillicores: null, schedulableCpuMillicores: null, allocatableCpuMillicores: null }],
    });
    expect(plan.memberTruths[0]).toMatchObject({
      configuredCapacity: 12, // 출처: #39519 unmeasured fallback
      cpuDerivedCapacity: null,
      effectiveCapacity: 12, // 출처: #39519 unmeasured fallback
      clampedByCpu: false,
      basis: 'unmeasured',
    });
    expect(plan.unplacedShards).toBe(0);
  });
});
