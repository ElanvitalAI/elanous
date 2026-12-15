import type { BatchHost, FleetBatchPolicy } from '../fleet-batch.js';

// 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · test peak / reserve ported from #42118
export const POLICY: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };
export const host = (gib: number, over: Partial<BatchHost> = {}): BatchHost => ({ hostname: 'laptop', totalRamMb: gib * 1024, freeRamMb: gib * 1024, cpus: 16, load1: 0, ...over });
