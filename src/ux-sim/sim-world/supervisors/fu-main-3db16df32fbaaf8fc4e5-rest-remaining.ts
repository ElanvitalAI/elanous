import { deepStrictEqual } from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as webTypeScenarios } from './web-types-on-main.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-3DB16DF32FBAAF8FC4E5-REST-REMAINING',
  title: 'The main web types proof runs twice in the same folder',
  async run(ctx) {
    const original = webTypeScenarios.find(scene => scene.id === 'WEB-TYPES-ON-MAIN');
    if (!original) throw new Error('The original WEB-TYPES-ON-MAIN scene is missing');
    deepStrictEqual(await original.run(ctx), { ok: true }, 'first run of the original scene');
    deepStrictEqual(await original.run(ctx), { ok: true }, 'second run in the same universe');
    return { ok: true };
  },
}];
