import { join } from 'node:path';
import { simWorldScenarios as conflictRepairScenarios } from './own-pr-conflict-repairs-itself.js';
import { simWorldScenarios as readyScenarios } from './fleet-pr-open-ready.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const constituents = [readyScenarios[0], conflictRepairScenarios[0]] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HANDS-OFF-PR-STATE-BY-THE-SYSTEM',
    title: 'Finished fleet PRs become ready and are checked, conflicts start one repair, unfinished drafts stay drafts',
    async run(ctx) {
      for (const scenario of constituents) {
        if (!scenario) return simWorldFailure('A constituent fleet proof scene is missing.');
        const outcome = await scenario.run({
          ...ctx,
          scenarioId: scenario.id,
          universeRoot: join(ctx.universeRoot, scenario.id),
        });
        if (!outcome.ok) return simWorldFailure(`${scenario.id}: ${outcome.diff}`, outcome.reason);
      }
      return { ok: true };
    },
  },
];
