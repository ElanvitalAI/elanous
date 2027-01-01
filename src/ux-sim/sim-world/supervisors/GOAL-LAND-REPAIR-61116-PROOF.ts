import { simWorldScenarios as repaired } from './case-repair-ea86b739-5347-1-rest-w4.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61116-PROOF',
  title: 'Conductor placement and eligible repair both work',
  async run(ctx) {
    const observed = new Set<string>();
    const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
      observed.add(kind);
      ctx.recorder.event(kind, data);
    } };
    const outcome = await repaired[0]!.run({ ...ctx, recorder });
    if (!outcome.ok) return outcome;
    if (!observed.has('case-repair-w4-placement') || !observed.has('case-repair-w4')) {
      return simWorldFailure('Both placement and repair paths must execute', `observed=${[...observed].join(',')}`);
    }
    return outcome;
  },
}];
