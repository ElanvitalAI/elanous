import { simWorldScenarios as chatAttachedPicture } from './chat-attached-picture-after-restart.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60397-PROOF',
  title: 'Merged PR #60397 head preserves attached chat picture persistence and 404 reporting on main',
  async run(ctx) {
    const result = await chatAttachedPicture[0]!.run(ctx);
    ctx.recorder.event('land-repair.60397.proof', { ok: result.ok });
    return result;
  },
}];
