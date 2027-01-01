import { join } from 'node:path';
import { officeEvent, vmStat } from '../desktop/WINGRID-OFFICE-SEES-FREE-MEMORY.js';
import { officePolicy } from '../../../land-graph/win-office.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-62896-PROOF',
  title: 'Mac reclaimable memory admits an office at the capacity boundary',
  async run(ctx) {
    const policy = officePolicy();
    const vmGb = 3 * policy.per_vm_gb;
    const admitGb = vmGb + policy.keepFreeMb / 1024;
    // Free pages alone cannot fit the office. Inactive and speculative pages
    // together bring it exactly to the admission threshold (3 VMs + keepFreeMb reserve).
    const enough = await officeEvent(join(ctx.universeRoot, 'enough'), vmStat(1, admitGb - 2, 1));
    if (enough.error || enough.observedMb !== admitGb * 1024 || enough.result?.members.length !== 3 ||
        enough.result.members.some((m: { phase: string }) => m.phase !== 'prepared') ||
        enough.calls.filter(c => c[0] === 'clone').length !== 3) {
      return simWorldFailure(`expected three prepared clones at ${admitGb} GB; observed ${JSON.stringify(enough)}`, 'reclaimable memory admission failed');
    }
    const low = await officeEvent(join(ctx.universeRoot, 'low'), vmStat(1, vmGb - 2, 0.5));
    const expectedLow = `Error: Insufficient carrier free RAM: ${(vmGb - 0.5).toFixed(2)} GB available, ${vmGb.toFixed(2)} GB needed for 3 members; 2 would fit`;
    if (low.error !== expectedLow || low.calls.length !== 0) {
      return simWorldFailure(`expected ${expectedLow} and no carrier operations; observed ${JSON.stringify(low)}`, 'insufficient memory boundary failed');
    }
    const unknown = await officeEvent(join(ctx.universeRoot, 'unknown'), 'vm_stat: no answer');
    const expectedUnknown = 'Error: Insufficient or unknown carrier free RAM: availability was not measured; no members can be admitted';
    if (unknown.error !== expectedUnknown || unknown.calls.length !== 0) {
      return simWorldFailure(`expected ${expectedUnknown} and no carrier operations; observed ${JSON.stringify(unknown)}`, 'unknown memory boundary failed');
    }
    ctx.recorder.event('office.memory.boundaries', { neededGb: admitGb, observedMb: enough.observedMb, prepared: 3, lowRefused: true, unknownRefused: true });
    return { ok: true };
  },
}];
