import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanTsWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { composeHooks } from '../../../app-run/compose.js';
import { simWorldScenarios as appScenes } from '../nexus/apps-run-hooks.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62871-PROOF',
  title: 'App hooks work and the exit callback passes the wait-line guard',
  async run(ctx) {
    const file = 'src/app-run/compose.ts';
    const source = readFileSync(join(import.meta.dir, '../../../..', file), 'utf8');
    const offenders = scanTsWaitLinesWithoutReason(source, file);
    if (offenders.length !== 0) return simWorldFailure(`Unexpected wait-line findings: ${JSON.stringify(offenders)}`);
    const hooks = composeHooks('proof');
    hooks.onExit?.(3, null);
    const appScene = appScenes.find(scene => scene.id === 'APPS-RUN-HOOKS');
    if (!appScene) return simWorldFailure('App service hooks scene is missing');
    return await appScene.run(ctx);
  },
}];
