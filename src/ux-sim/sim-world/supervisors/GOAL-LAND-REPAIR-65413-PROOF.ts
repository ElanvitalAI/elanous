import assert from 'node:assert/strict';
import { simWorldScenarios as thumbnail } from '../desktop/live-eyes-last-sent-thumbnail.js';
import { simWorldScenarios as changedView } from '../desktop/LIVE-EYES-VIEW-CHANGED.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65413-PROOF',
  title: 'The transmitted thumbnail and the changing view both work',
  async run(ctx) {
    assert.deepEqual(await thumbnail[0]!.run(ctx), { ok: true });
    assert.deepEqual(await changedView[0]!.run(ctx), { ok: true });
    ctx.recorder.event('live-eyes.thumbnail-and-view', { both: true });
    return { ok: true };
  },
}];
