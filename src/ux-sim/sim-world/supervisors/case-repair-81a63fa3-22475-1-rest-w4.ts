import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { simWorldScenarios as landScenes } from '../land/promise-kept-win-receipt-plan-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-81A63FA3-22475-1-REST-W4',
  title: 'Registered batch receipt scene keeps its checks',
  async run(ctx) {
    const pack = parse(readFileSync(new URL('../../worlds/packs/land/PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH.yaml', import.meta.url), 'utf8'));
    if (pack.world !== 'land' || !pack.scenarios?.some((row: { id: string; module: string }) =>
      row.id === 'PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH' && row.module === 'src/ux-sim/sim-world/land/promise-kept-win-receipt-plan-batch.ts')) {
      return simWorldFailure('land-scene-not-registered', 'Expected the registered land batch scene');
    }
    const scene = landScenes.find(row => row.id === 'PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH');
    if (!scene) return simWorldFailure('land-scene-missing', 'Expected PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH');
    ctx.recorder.step('run-registered-land-batch-and-preservation-checks');
    return await scene.run(ctx);
  },
}];
