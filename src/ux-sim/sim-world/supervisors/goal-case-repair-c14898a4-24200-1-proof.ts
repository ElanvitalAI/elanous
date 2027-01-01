import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { worktreeDeliveryReason } from '../../../worker/fleet-child-harness.js';
import { judgeGraphRunEnd, parseGraphRunEnd } from '../../../worker/child-harness-graph.js';
import { runRepair } from './repair-no-ship-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-C14898A4-24200-1-PROOF',
  title: 'Worktree completion says why and what delivery remains',
  async run(ctx) {
    try {
      const runtimes = loadWorkerFleetPolicy().drivers['child-harness']!.runtimes;
      const end = parseGraphRunEnd(JSON.stringify({ stage: 'worktree-completed', ok: true, runId: 'run-9ce812e3-757a-4700-83b9-99a768639236', engine: 'graph', graphRunId: 'si-run-9ce812e3-757a-4700-83b9-99a768639236', detail: 'worktree-only completion: PR creation skipped: it stays as it is' }));
      const report = (argv: readonly string[], selected: { repair: boolean; ship: boolean; selfChecked: boolean }) =>
        judgeGraphRunEnd({ ...end, worktreeDelivery: worktreeDeliveryReason(argv, selected) }, 0, { 'worktree-completed': 'done' }, null, 'kinds agent 1 · gate 2 · git 1 · judge 1').reply;
      const repair = report(runtimes['graph-repair']!, { repair: true, ship: false, selfChecked: false });
      assert.match(repair, /PR creation skipped/); assert.match(repair, /existing PR repair: push the repair to the existing PR branch/);
      const hq = report(runtimes['graph-ship']!, { repair: false, ship: true, selfChecked: false });
      assert.match(hq, /PR creation skipped/); assert.match(hq, /local handoff to HQ is next; HQ shipment and PR creation await/); assert.doesNotMatch(hq, /HQ shipped/);
      const checked = report(runtimes.graph!.map(a => a === '--open-pr' ? '--no-open-pr' : a), { repair: false, ship: false, selfChecked: true });
      assert.match(checked, /PR creation skipped/); assert.match(checked, /self-check: the outer walk checks the work and handles PR creation/);
      assert.doesNotMatch(report(runtimes.graph!, { repair: false, ship: false, selfChecked: false }), /delivery path:/);
      const actual = await runRepair(join(ctx.universeRoot, ctx.engine, 'delivery-reason'), 'unavailable');
      assert.match(actual.reply, /existing PR repair: local handoff to HQ is next; HQ shipment to the existing PR branch awaits/);
      assert.doesNotMatch(actual.reply, /HQ shipped/);
      ctx.recorder.event('delivery-reports', { repair, hq, checked, repairHq: actual.reply });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('worktree delivery selection was not reported', String(error));
    }
  },
}];
