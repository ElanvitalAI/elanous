import assert from 'node:assert/strict';
import { simWorldScenarios as nexusScenes } from '../nexus/ELAN-ASK-RUN-601E5518-7273-4588-89A8-DD58D040AB91-1-REST-OPEN.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65002-PROOF',
  title: 'Mission events and Apple transport checks survive together',
  async run(ctx) {
    async function observe() {
      const events: Array<{ name: string; data: unknown }> = [];
      const recorder = { ...ctx.recorder, event: (name: string, data: unknown) => events.push({ name, data }) };
      const outcome = await nexusScenes[0]!.run({ ...ctx, recorder } as SimWorldScenarioContext);
      assert.deepEqual(events, [
        { name: 'mission-turn-events', data: { phases: ['start', 'end'] } },
        { name: 'activity-push', data: { sent: 3, dead: 1 } },
        { name: 'activity-push-transport', data: { requests: 4, dead: 'gone', unavailable: 'failed', alertTopicPreserved: true } },
      ]);
      assert.deepEqual(outcome, { ok: false, diff: 'lifecycle restart recovery is not proved', reason: 'lifecycle restart recovery is not proved' });
    }
    await observe();
    await Promise.all([observe(), observe()]);
    return { ok: true };
  },
}];
