import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-5FBB9BCA-18484-1-PROOF',
  title: 'Targeted stop reaches only the selected computer',
  async run(ctx) {
    let started!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const steps: string[] = [];
    const service = createScreenEntryService({
      stateRoot: () => ctx.universeRoot, platform: () => 'darwin',
      twoComputerRun: async (_parts, _call, plan) => {
        steps.push('windows first', 'mac first'); started(); await gate;
        if (!plan.computerSignals.windows.aborted) steps.push('windows second');
        if (!plan.computerSignals.mac.aborted) steps.push('mac second');
        return { ok: true, windows: plan.computerSignals.windows.aborted ? 'stopped' : 'done', mac: plan.computerSignals.mac.aborted ? 'stopped' : 'done' };
      },
    });
    const owner = { sessionId: 'owner', isLocalDesktop: true, isOperator: true };
    const request = { app: 'Notes', say: 'Independently: Windows make a table; Mac write a note' };
    const plan = await service.prepare(owner, request);
    if (!plan.ok) return simWorldFailure(JSON.stringify(plan), 'Expected approval');
    const running = service.run(owner, { ...request, approvalId: plan.approvalId, planHash: plan.planHash });
    await ready;
    const stop = await service.steer(owner, { run: plan.run, say: 'stop windows' });
    release();
    const result = await running;
    if (!stop.ok || JSON.stringify(steps) !== JSON.stringify(['windows first', 'mac first', 'mac second']) || JSON.stringify(result) !== JSON.stringify({ ok: true, windows: 'stopped', mac: 'done' })) return simWorldFailure(JSON.stringify({ stop, steps, result }), 'Expected only Windows stopped and Mac completed');
    ctx.recorder.event('targeted-stop', { steps, result });
    return { ok: true };
  },
}];
