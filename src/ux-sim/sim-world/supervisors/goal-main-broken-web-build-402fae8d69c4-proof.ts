import { resolve } from 'node:path';
import { inspectWebImportBoundary } from '../../../../apps/pwa/scripts/web-import-boundary.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-BROKEN-WEB-BUILD-402FAE8D69C4-PROOF',
  title: 'The web page imports its wire types without pulling in server programs',
  async run(ctx) {
    const problems = inspectWebImportBoundary(resolve(import.meta.dir, '../../../..'));
    if (problems.length) return simWorldFailure('web build inputs are not isolated', problems.join('; '));
    ctx.recorder.event('web-import-boundary', { problems: 0 });
    return { ok: true };
  },
}];
