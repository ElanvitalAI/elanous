import { deskAsk, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';
import type { SimWorldScenario } from '../types.js';

/** SPOT-WANT-FROM-QUEUE-DEPTH (12-17 12:3x live): the desk asked test-run +4 (its step_max_slots) while its own queue-depth need read
 *  15 slots (userns queue 135 · target 15 min) → ⌈4 ÷ 3⌉ = 2 spots and the queue kept growing. The spot ask reads the need. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-WANT-FROM-QUEUE-DEPTH',
  title: 'A refused desk ask counts the queue-depth need, not the step-capped slots',
  async run(ctx) {
    const policy = loadSpotPolicy();
    const now = new Date('2026-12-17T03:30:00Z');
    const rows = [
      { v: 1, type: 'request', id: 'req-1', at: '2026-12-17T03:20:00Z', by: 'GATE-DESK', kind: 'scale-up', lane: 'test-run', slots: 4, ttlMin: 10, expiresAt: '2026-12-17T03:30:00Z',
        jobKind: 'e4-evidence+sim-scene', requiredHostTag: 'capability:userns',
        reason: { queued: 135, oldestAgeMin: 280, estMin: 2.8, targetMin: 15, running: 0, room: 0, needSlots: 15 } },
      { v: 1, type: 'response', id: 'resp-1', at: '2026-12-17T03:22:00Z', by: 'GUARDIAN', requestId: 'req-1', requestKind: 'scale-up', lane: 'test-run',
        decision: 'refused', grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0, why: '빈 후보 호스트 없음' },
    ] as unknown as CapRow[];
    const depth = deskAsk(rows, now, policy);
    const step = deskAsk(rows, now, { ...policy, demand: { ...policy.demand, deskNeedFromQueue: false } });
    const approved = deskAsk([rows[0]!, { ...(rows[1] as object), decision: 'approved', grantedSlots: 4 } as unknown as CapRow], now, policy);
    const observed = {
      policyOn: policy.demand.deskNeedFromQueue,
      depthWorkers: depth?.workers ?? 0,
      stepWorkers: step?.workers ?? 0,
      approvedResidualWorkers: approved?.workers ?? 0,
      sustained: depth?.sustained === true,
    };
    ctx.recorder.event('spot-want-depth', observed);
    const expected = { policyOn: true, depthWorkers: Math.ceil(15 / policy.demand.slotsPerWorker), stepWorkers: Math.ceil(4 / policy.demand.slotsPerWorker),
      approvedResidualWorkers: 0, sustained: true };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
