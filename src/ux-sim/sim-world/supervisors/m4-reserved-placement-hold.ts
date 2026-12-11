// RESERVED-R2-CAPSULE-GATE-3: withdraw the selected cloud member during real scheduler placement observation.
import { PodPoolScheduler } from '../../../task-orchestrator/surfaces/pod-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M4-RESERVED-PLACEMENT-HOLD',
  title: 'A hold during placement observation refuses admission',
  async run(ctx) {
    const pool = new PodPoolScheduler([
      { context: 'full', sshHost: 'aws3', capacity: 1, k3dCluster: 'full', federationRole: 'task' },
      { context: 'cloud', sshHost: 'aws2', capacity: 4, k3dCluster: 'cloud', federationRole: 'cloud' },
    ], { occupancy: () => ({ full: { occupied: 1 }, cloud: { occupied: 0 } }) });
    let observed = '';
    let refusal = '';
    const acquired = await pool.tryAcquire(undefined, (reason) => { refusal = reason; }, {
      onPlacement: (placement) => {
        observed = placement.member;
        ctx.recorder.event('placement-observed', { member: placement.member, reason: placement.reason, inflight: pool.snapshot() });
        pool.disableCloudMember('cloud');
        ctx.recorder.event('hold-activated', { member: 'cloud' });
      },
    });
    const inflight = pool.snapshot();
    ctx.recorder.event('admission-result', { member: acquired?.context ?? null, refusal, inflight });
    if (observed !== 'cloud' || acquired !== null || !refusal.includes('배치 관측 후 hold') || !refusal.includes('cloud') || inflight.cloud !== 0) {
      return { ok: false, reason: 'placement hold did not refuse and release the selected member', diff: JSON.stringify({ observed, acquired: acquired?.context ?? null, refusal, inflight }) };
    }
    // Positive control: a fresh, unheld pool still admits the same candidate.
    const control = new PodPoolScheduler([
      { context: 'cloud', sshHost: 'aws2', capacity: 4, k3dCluster: 'cloud', federationRole: 'cloud' },
    ], { occupancy: () => ({ cloud: { occupied: 0 } }) });
    const admitted = await control.tryAcquire();
    ctx.recorder.event('unheld-control', { member: admitted?.context ?? null });
    if (admitted?.context !== 'cloud') return { ok: false, reason: 'unheld control was not admitted', diff: JSON.stringify(admitted) };
    control.release(admitted);
    return { ok: true };
  },
}];
