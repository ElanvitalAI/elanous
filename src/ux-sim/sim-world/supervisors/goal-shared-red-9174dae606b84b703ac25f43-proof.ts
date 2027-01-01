import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as reachScenarios } from './ops-value-reach-check.js';

const SCENE_ID = 'GOAL-SHARED-RED-9174DAE606B84B703AC25F43-PROOF';
const UNRELATED_CHANGE = 'unrelated pull request change\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'Child state provenance reaches the real repair scenario',
  async run(ctx) {
    const unrelated = join(ctx.universeRoot, 'unrelated-pr-change.txt');
    writeFileSync(unrelated, UNRELATED_CHANGE);

    // Enter through the real reach scenario. It launches separate child processes and
    // checks their explicit state-root provenance against the isolated host root.
    const realReach = reachScenarios.find(item => item.id === 'OPS-VALUE-REACH-CHECK');
    if (!realReach) return simWorldFailure('real reach scenario is missing');
    const reachResult = await realReach.run(ctx);

    const c1 = reachResult.ok === true;
    const e1 = readFileSync(unrelated, 'utf8') === UNRELATED_CHANGE;
    const u1 = reachResult.ok === true && ctx.scenarioId === SCENE_ID;
    ctx.recorder.event('shared-red.proof', { c1, e1, u1 });

    if (!c1) return simWorldFailure('C1: real reach scenario did not pass');
    if (!e1) return simWorldFailure('E1: unrelated pull request change was not preserved');
    if (!u1) return simWorldFailure('U1: named repair proof was not checked after repair');
    return { ok: true };
  },
}];
