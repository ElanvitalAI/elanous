import { simWorldScenarios as landScenarios } from '../land/goal-post-land-core-58518-proof.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61922-PROOF',
  title: 'Nested post-land scenes run with an event-only caller',
  async run(ctx) {
    const scene = landScenarios.find(row => row.id === 'GOAL-POST-LAND-CORE-58518-PROOF');
    if (!scene) return simWorldFailure('Existing post-land scene is missing');
    const events: string[] = [];
    // Exercise the older direct-caller contract while forwarding real scenario events.
    const recorder = { event(name: string, data?: Readonly<Record<string, unknown>>) {
      events.push(name);
      ctx.recorder.event(name, data);
    } } as SimWorldScenarioContext['recorder'];
    const result = await scene.run({ ...ctx, recorder });
    if (!result.ok) return simWorldFailure(`Post-land scene failed: ${JSON.stringify(result)}`);
    if (!events.includes('mail-proof')) return simWorldFailure('Nested mail proof did not run');
    return { ok: true };
  },
}];
