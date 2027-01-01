import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as office } from '../desktop/WINGRID-ADD-OR-CHANGE-ONE-PC.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { proveContinuity } from './wingrid-continuity.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-55B8BF53EAE29DB1D1AC9187-PROOF',
  title: 'Office member changes preserve other PCs',
  async run(ctx) {
    const sentinel = join(ctx.universeRoot, 'unrelated-change.txt');
    writeFileSync(sentinel, 'unrelated change remains intact\n');
    const scene = office.find(s => s.id === 'WINGRID-ADD-OR-CHANGE-ONE-PC');
    if (!scene) return simWorldFailure('missing-check', 'Office membership check is missing');
    const result = await scene.run(ctx);
    if (!result.ok) return result;
    await proveContinuity(join(ctx.universeRoot, 'continuity'));
    if (readFileSync(sentinel, 'utf8') !== 'unrelated change remains intact\n') {
      return simWorldFailure('unrelated-change', 'Unrelated change was modified');
    }
    return { ok: true };
  },
}];
