// GOAL-MAIN-TYPES-01AFFABCCCF3-PROOF — Main recovery proof keeps scenario outcomes typed and complete
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as parityScenarios } from './GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF.js';

const repo = resolve(import.meta.dir, '../../../..');
const parityScenarioId = 'GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-01AFFABCCCF3-PROOF',
  title: 'Main recovery proof keeps scenario outcomes typed and complete',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const repairedSource = readFileSync(join(repo, 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF.ts'), 'utf8');
    const completeFailure = "return simWorldFailure('Expected exactly one drag fixture for the disabling mutation')";
    if (!repairedSource.includes(completeFailure)) {
      return simWorldFailure('TS2322: recovery scenario outcome is not assignable to SimWorldScenarioOutcome', 'required diff repair is missing');
    }

    const parityScenario = parityScenarios.find((scenario) => scenario.id === parityScenarioId);
    if (!parityScenario) return simWorldFailure(`Missing real recovery scenario: ${parityScenarioId}`);

    const outcome: SimWorldScenarioOutcome = await parityScenario.run(ctx);
    if (!outcome.ok) return outcome;

    ctx.recorder.event('main-types.outcome', { ok: true, required: 'SimWorldScenarioOutcome' });
    return { ok: true };
  },
}];
