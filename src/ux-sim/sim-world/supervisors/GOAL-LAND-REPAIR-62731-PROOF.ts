import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as room } from './GOAL-HOST-ROOM-HEALS-PROOF.js';
import { simWorldScenarios as cleaning } from '../guardian/SAFE-CLEANING-THEN-MANY-SERVERS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62731-PROOF',
  title: 'Keep rotating previews and clean short servers concurrently',
  async run(ctx) {
    const preview = await room[0]!.run(ctx);
    if (!preview.ok) return preview;
    const clean = await cleaning[0]!.run(ctx);
    if (!clean.ok) return clean;
    ctx.recorder.event('repair-62731.paths', { preview: 'ok', cleaning: 'ok' });
    return { ok: true };
  },
}];
