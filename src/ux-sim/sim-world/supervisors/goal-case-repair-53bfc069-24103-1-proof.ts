// Worktree-only implementation through the graph child and a real empty local shipment.
import { join } from 'node:path';
import { runRepair } from './repair-no-ship-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-53BFC069-24103-1-PROOF',
  title: 'Worktree explanations survive an empty shipment',
  async run(ctx) {
    const root = join(ctx.universeRoot, ctx.engine, 'explanation-proof');
    const explained = await runRepair(root, 'explained');
    ctx.recorder.event('explained', { state: explained.state, reason: explained.reason, reply: explained.reply });
    if (explained.state !== 'blocked' || !explained.reason.includes('nothing to ship') || !explained.reply.includes('The violet lantern was already aligned.')) {
      return simWorldFailure('empty shipment lost its implementation explanation', 'C1 explanation and no-shipment fact');
    }
    const unavailable = await runRepair(root, 'unavailable');
    ctx.recorder.event('unavailable', { state: unavailable.state, reason: unavailable.reason, reply: unavailable.reply });
    if (unavailable.state !== 'blocked' || unavailable.reason !== 'nothing to ship' || unavailable.reply.includes('implementation explanation:')) {
      return simWorldFailure('unavailable explanation was misrepresented', 'C1 unavailable explanation');
    }
    return { ok: true };
  },
}];
