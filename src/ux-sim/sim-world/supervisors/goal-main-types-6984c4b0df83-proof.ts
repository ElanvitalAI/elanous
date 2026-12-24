import { simWorldScenarios as fleet } from '../fleet/unnamed-cause-needs-no-answer.js';
import { checkHostShareRows } from '../guardian/lane-host-share-row-checks.js';
import { simWorldScenarios as judge } from '../judge/judge-collect-changed-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-6984C4B0DF83-PROOF',
  title: 'Sim scene type repairs preserve real behavior',
  async run(ctx) {
    const first = await fleet[0]!.run(ctx);
    if (!first.ok) return simWorldFailure(`fleet: ${first.diff}`);
    const second = checkHostShareRows(ctx);
    if (!second.ok) return simWorldFailure(`guardian: ${second.diff}`);
    const third = await judge[0]!.run(ctx);
    if (!third.ok) return simWorldFailure(`judge: ${third.diff}`);
    return { ok: true };
  },
}];
