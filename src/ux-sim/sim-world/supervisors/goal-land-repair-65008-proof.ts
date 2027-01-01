import { simWorldScenarios as audit } from './heal-fix-auditor-organ-qa-retro-ineffective-kpi-2612302113.js';
import { simWorldScenarios as scoped } from './cause-elsewhere-a951a92017.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65008-PROOF',
  title: 'Legacy qa-retro replay and measured-target recovery coexist',
  async run(ctx) {
    const replay = await audit[0]!.run(ctx);
    if (!replay.ok) return replay;
    return scoped[0]!.run(ctx);
  },
}];
