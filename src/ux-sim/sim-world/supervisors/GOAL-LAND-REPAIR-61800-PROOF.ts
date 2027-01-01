import { simWorldScenarios as existing } from './GOAL-LAND-REPAIR-61994-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61800-PROOF',
  title: 'Strict GitRun and post-land paths run together',
  async run(ctx) {
    const scene = existing.find(row => row.id === 'GOAL-LAND-REPAIR-61994-PROOF');
    if (!scene) return simWorldFailure('Existing GitRun and post-land proof missing');
    const events: string[] = [];
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      events.push(name);
      ctx.recorder.event(name, data);
    } };
    const result = await scene.run({ ...ctx, recorder });
    if (!result.ok) return result;
    if (!events.includes('post-land-core-58518-rest-e1')) return simWorldFailure('Post-land mail routing proof did not run');
    return { ok: true };
  },
}];
