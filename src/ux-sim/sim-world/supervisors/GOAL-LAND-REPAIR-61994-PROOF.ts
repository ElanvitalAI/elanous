import { simWorldScenarios as landScenarios } from '../land/goal-post-land-core-61902-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61994-PROOF',
  title: 'The strict GitRun proof preserves the real post-land outcome',
  async run(ctx) {
    const scene = landScenarios.find(row => row.id === 'GOAL-POST-LAND-CORE-61902-PROOF');
    if (!scene) return simWorldFailure('Existing GitRun proof is missing');
    const events: Array<{ name: string; data: Readonly<Record<string, unknown>> | undefined }> = [];
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      events.push({ name, data });
      ctx.recorder.event(name, data);
    } };
    const result = await scene.run({ ...ctx, recorder });
    if (!result.ok) return simWorldFailure(`GitRun proof failed: ${JSON.stringify(result)}`);
    const strict = events.find(event => event.name === 'strict-gitrun')?.data;
    const synthetic = strict?.synthetic;
    if (!strict || !Array.isArray(strict.actual) || strict.actual.length !== 0 || strict.unsupported !== false || !Array.isArray(synthetic)
      || !synthetic.some(d => d.code === 2353 && typeof d.message === 'string' && d.message.includes('stderr'))) {
      return simWorldFailure(`Strict GitRun evidence missing or incorrect: ${JSON.stringify(strict)}`);
    }
    if (!events.some(event => event.name === 'ordinary-main-land')) return simWorldFailure('Existing post-land behavior was not exercised');
    return { ok: true };
  },
}];
