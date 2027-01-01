// The predecessor scene must allow the repair's single legacy warning without
// losing its checks on current main or accepting duplicate disagreements.
import { oneRoleDisagreement, simWorldScenarios as predecessor } from './host-roles-one-source.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-817DBAA4AB',
  title: 'Host-role scene accepts one compatible disagreement warning',
  async run(ctx) {
    const result = await predecessor[0]!.run(ctx);
    if (!result.ok) return result;
    const legacy = 'host roles differ: box · ledger=[gate] · policy=[gate,test]';
    const modern = 'host roles disagree for box: ledger=["gate"] policy=["gate","test"]';
    const accepts = (warnings: string[]) => oneRoleDisagreement(warnings, 'box', ['gate'], ['gate', 'test']);
    if (!accepts([legacy])) return simWorldFailure('legacy warning rejected', 'legacy warning rejected');
    if (!accepts([modern])) return simWorldFailure('current warning rejected', 'current warning rejected');
    if (accepts([legacy, modern])) return simWorldFailure('duplicate warning accepted', 'duplicate warning accepted');
    if (accepts([])) return simWorldFailure('missing warning accepted', 'missing warning accepted');
    if (accepts(['host roles differ: box · ledger=[test] · policy=[gate,test]'])) return simWorldFailure('wrong values accepted', 'wrong values accepted');
    if (!accepts(['host roles differ: another · ledger=[] · policy=[gate]', legacy])) return simWorldFailure('other host changed result', 'other host changed result');
    return { ok: true };
  },
}];
