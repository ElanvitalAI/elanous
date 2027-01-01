import { simWorldScenarios as original } from './case-repair-4c55897e-6576-1-rest-c1.js';
import type { SimWorldScenario } from '../types.js';
import { join } from 'node:path';
import { infoResponseNotice } from '../../../kit/cos-capacity/info-response-fixture.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'GOAL-LAND-REPAIR-61446-PROOF',
  title: 'Wake readback routing and ownerless handling coexist',
  async run(ctx) {
    ctx.readProduct('src/kit/cos-capacity/supervisor.ts');
    ctx.readProduct('src/kit/cos-capacity/info-response-fixture.ts');
    const result = await original[0]!.run(ctx);
    if (!result.ok) return result;
    let thread: string | undefined;
    const io = liveIncidentIo(join(ctx.universeRoot, 'information-thread'), (_key, _to, _body, meta) => {
      thread = meta?.threadRef;
      return true;
    });
    if (!io?.notify) return { ok: false, diff: 'incident io unavailable' };
    io.notify(infoResponseNotice);
    if (thread !== 'incident:unmapped-info') return { ok: false, diff: `information notice thread: ${String(thread)}` };
    return { ok: true };
  },
}];
