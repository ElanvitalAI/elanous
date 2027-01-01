import { runMirrorTransfer } from '../ops/promote-mirror-symlink.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62342-PROOF',
  title: 'PR #62342 promotion uses the shared daemon port and refuses unsafe mirrors',
  async run(ctx) {
    const installed = runMirrorTransfer(`${ctx.universeRoot}/installed`, 'transient');
    const forged = runMirrorTransfer(`${ctx.universeRoot}/forged`, 'forged');
    const busy = runMirrorTransfer(`${ctx.universeRoot}/busy`, 'busy');
    const observed = {
      installed: { ok: installed.ok, copy: installed.copy?.status, holder: installed.holder, generation: installed.generation },
      forged: { ok: forged.ok, copy: forged.copy?.status, mutations: forged.mutations.length },
      busy: { ok: busy.ok, copy: busy.copy?.status, mutations: busy.mutations.length },
    };
    ctx.recorder.event('land.repair.62342', observed);
    const passed = installed.ok && installed.copy?.status === 'done'
      && installed.holder === 'host-b' && installed.generation === 8
      && !forged.ok && forged.copy?.status === 'failed' && forged.mutations.length === 0
      && !busy.ok && busy.copy?.status === 'failed' && busy.mutations.length === 0;
    return passed ? { ok: true } : { ok: false, reason: 'PR #62342 promotion repair contract failed', diff: JSON.stringify(observed) };
  },
}];
