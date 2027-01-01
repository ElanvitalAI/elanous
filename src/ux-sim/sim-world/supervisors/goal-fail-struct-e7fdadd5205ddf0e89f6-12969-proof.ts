import { runRepair } from './repair-no-ship-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-E7FDADD5205DDF0E89F6-12969-PROOF',
  title: 'Blocked repair preserves its cause and shipping outcome',
  async run(ctx) {
    const blocked = await runRepair(ctx.universeRoot, 'blocked');
    ctx.recorder.event('blocked-repair', { state: blocked.state, reason: blocked.reason });
    if (blocked.state !== 'blocked' || !blocked.reason.includes('distinct-blocker') || !blocked.reason.includes('nothing to ship'))
      return simWorldFailure(`blocked repair must retain distinct-blocker and nothing to ship; observed ${blocked.state}: ${blocked.reason}`);
    const failed = await runRepair(ctx.universeRoot, 'ship-error');
    ctx.recorder.event('shipping-failed', { state: failed.state, reason: failed.reason });
    if (failed.state !== 'blocked' || !failed.reason.includes('ship-to-hq failed: shipping disk unavailable'))
      return simWorldFailure(`shipping failure must block completion with its cause; observed ${failed.state}: ${failed.reason}`);
    return { ok: true };
  },
}];
