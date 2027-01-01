import { runRepair } from './repair-no-ship-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-E7FDADD5-12969-1-PROOF',
  title: 'Repair keeps its blocker and shipment result',
  async run(ctx) {
    const blocked = await runRepair(ctx.universeRoot, 'blocked');
    ctx.recorder.event('blocked-repair', { state: blocked.state, reason: blocked.reason });
    if (blocked.state !== 'blocked' || !blocked.reason.includes('distinct-blocker') || !blocked.reason.includes('nothing to ship'))
      return simWorldFailure(`blocked repair must name distinct-blocker and nothing to ship; observed ${blocked.state}: ${blocked.reason}`);
    const failed = await runRepair(ctx.universeRoot, 'ship-error');
    ctx.recorder.event('shipping-failed', { state: failed.state, reason: failed.reason });
    if (failed.state !== 'blocked' || !failed.reason.includes('ship-to-hq failed: shipping disk unavailable'))
      return simWorldFailure(`done repair must be blocked with shipping error; observed ${failed.state}: ${failed.reason}`);
    return { ok: true };
  },
}];