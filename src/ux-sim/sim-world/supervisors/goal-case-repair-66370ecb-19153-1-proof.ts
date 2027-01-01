import { failureLine } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-66370ECB-19153-1-PROOF',
  title: "A no-artifact failure preserves the child's blocker",
  async run(ctx) {
    const reason = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · nothing to ship · turns 5 · session b71e835d-882f-46f4-ad58-238d1ce55227 · last reply: CHILD_RESULT LAND-REPAIR-62029 pr=62029 head=0a84b27962c9 tests=10/1 scope or contract decision required';
    const line = failureLine({ goal: 'LAND-REPAIR-62029', reason }, 'Repair the landing');
    const withTool = failureLine({ goal: 'CELL', reason: 'done without artifact: there is no commit and no changed file to ship (subagent completed · last tool test → failed) · last reply: waiting for decision' }, 'Finish the goal');
    ctx.recorder.event('failure-line', { line, withTool });
    if (line !== 'LAND-REPAIR-62029 changed nothing · asked for: Repair the landing · last reply: CHILD_RESULT LAND-REPAIR-62029 pr=62029 head=0a84b27962c9 tests=10/1 scope or contract decision required') return simWorldFailure('decision blocker or goal missing, or tool failure invented', String(line));
    if (withTool !== 'CELL changed nothing · asked for: Finish the goal · last tool test → failed · last reply: waiting for decision') return simWorldFailure('available tool or reply missing', String(withTool));
    return { ok: true };
  },
}];
