import { deepStrictEqual } from 'node:assert';
import type { SimWorldScenario } from '../types.js';
import { loadWorldCatalog, runElanWorld } from '../worker/elan-worlds.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-WORLD-APPROVAL-STEP',
  title: 'Required push approval raises one card before work',
  async run(ctx) {
    const { worlds, request, physics_common: physics } = loadWorldCatalog();
    const enterprise = worlds.find(row => row.id === 'W-enterprise')!;
    for (const approval of ['approved', undefined, 'rejected'] as const) {
      const row = { ...enterprise, answers: approval ? { approval } : undefined };
      const trace = await runElanWorld(row, request, physics, ctx.seed, ctx.universeRoot);
      const asksAndWork = trace.steps.filter(step => step.kind === 'ask' || step.kind === 'organ');
      const observed = {
        verdict: trace.verdict,
        reason: trace.reason,
        steps: asksAndWork.map(step => step.kind),
        hints: trace.hints,
        organs: trace.organs,
      };
      ctx.recorder.event('world.push-approval', { approval: approval ?? null, ...observed });
      if (approval === 'approved') ctx.recorder.event('simkit.metric', {
        tasks: 1, completed: Number(trace.verdict === 'done'), hints: trace.hints.length, calls: trace.organs.length,
      });
      deepStrictEqual(observed, approval === 'approved' ? {
        verdict: 'done', reason: 'done-when passed', steps: ['ask', 'organ', 'organ', 'organ', 'organ'],
        hints: [], organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'],
      } : {
        verdict: 'failed',
        reason: approval === 'rejected' ? 'rejected: Approve pushes for this run' : 'needs approval: Approve pushes for this run',
        steps: ['ask'], hints: [], organs: [],
      });
    }

    const ordinary = worlds.find(row => row.id === 'W-fed')!;
    const trace = await runElanWorld(ordinary, request, physics, ctx.seed, ctx.universeRoot);
    deepStrictEqual([trace.verdict, trace.hints, trace.steps.filter(step => step.kind === 'ask')], ['done', [], []]);
    ctx.recorder.event('simkit.metric', {
      tasks: 1, completed: Number(trace.verdict === 'done'), hints: trace.hints.length, calls: trace.organs.length,
    });
    return { ok: true };
  },
}];
