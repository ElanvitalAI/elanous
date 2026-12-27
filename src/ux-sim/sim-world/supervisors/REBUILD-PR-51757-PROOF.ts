import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as goalReplanScenarios } from '../land/goal-replan.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51757-PROOF',
  title: 'A refusal can change the goal: the graph drafts, another brain looks, and the contract door writes (GOAL-REPLAN)',
  async run(ctx) {
    const failures: string[] = [];
    const results: Array<{ id: string; ok: boolean; diff?: string }> = [];
    for (const scenario of goalReplanScenarios) {
      const res = await scenario.run(ctx);
      results.push({ id: scenario.id, ok: res.ok, ...(!res.ok && res.diff ? { diff: res.diff } : {}) });
      if (!res.ok) failures.push(`${scenario.id}: ${res.diff ?? res.reason ?? 'failed'}`);
    }
    ctx.recorder.event('supervisors.goal-replan-proof', { results });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
