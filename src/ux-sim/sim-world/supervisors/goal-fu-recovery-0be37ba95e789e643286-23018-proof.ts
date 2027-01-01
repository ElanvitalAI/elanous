// The recorded repair found a separate scene type error already fixed on main. This scene pins that fix and the repair handoff;
// it does not establish the target PR's same-head pregate or readiness.
import { endAfterRepair, repairPushBack } from '../../../worker/capsule-repair-target.js';
import { simWorldScenarios as upstream } from './cause-elsewhere-9a1a38a335.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-0BE37BA95E789E643286-23018-PROOF',
  title: 'The upstream scene typechecks and a no-change repair stays blocked',
  async run(ctx) {
    const scene = upstream.find(item => item.id === 'CAUSE-ELSEWHERE-9A1A38A335');
    if (!scene) return simWorldFailure('The upstream typecheck scene is missing');
    const result = await scene.run(ctx);
    if (!result.ok) return simWorldFailure('The upstream scene fix failed', JSON.stringify(result));
    const target = { pr: 61780, branch: 'fleet/repair-example', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' };
    const ops = { git(_cwd: string, args: readonly string[]) {
      if (args[0] === 'rev-parse') return 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n';
      if (args[0] === 'ls-remote') return 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/heads/fleet/repair-example\n';
      throw new Error(`unexpected git operation: ${args[0]}`);
    } };
    const pushed = repairPushBack({ target, checkouts: [ctx.universeRoot], repo: ctx.universeRoot, remote: 'origin', push: true, ops });
    const end = endAfterRepair({ state: 'done', turns: 1, sessionId: null, reason: 'subagent completed', reply: 'already fixed on main' }, target, pushed, 'LAND-REPAIR-61780');
    if (end.state !== 'blocked' || end.reply.split('\n').at(-1) !== 'CHILD_RESULT LAND-REPAIR-61780 pr=none head=aaaaaaaaaaaa repair: no commit reached fleet/repair-example')
      return simWorldFailure('A no-change reply must not claim that the repair reached the PR', JSON.stringify(end));
    ctx.recorder.event('repair-handoff', { upstreamScene: 'pass', noChange: 'blocked' });
    return { ok: true };
  },
}];
