// Partial evidence for TC-MAIL-487226: existing prescription recovery, not throughput or a TC mail reply.
import { stuckDoor } from '../land/train-manager-act-stuck.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-487226',
  title: 'A refused train-manager prescription expires and later work proceeds',
  async run(ctx) {
    const result = await stuckDoor(ctx.universeRoot);
    ctx.recorder.event('prescription-recovery', result);
    if (result.before.join() !== 'no-receipt') return simWorldFailure('other-work-did-not-proceed', JSON.stringify(result));
    if (result.after.join() !== 'no-receipt,pregate-red') return simWorldFailure('next-round-did-not-run', JSON.stringify(result));
    if (result.errors !== 2) return simWorldFailure('door-failures-not-recorded', JSON.stringify(result));
    if (result.expired.join() !== 'pregate-red') return simWorldFailure('failed-prescription-did-not-expire', JSON.stringify(result));
    return { ok: true };
  },
}];
