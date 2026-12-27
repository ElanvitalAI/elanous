// RESOURCE-FACTS-SCENES-GREEN: one evidence command for the existing real-path scenarios.
// Each row gets a separate universe; the original scenario owns its literal assertions.
import { join } from 'node:path';
import { simWorldScenarios as rows } from './resource-facts.js';
import type { SimWorldScenario } from '../types.js';

const ids = ['RF-MAINTENANCE', 'RF-PAID-NOT-APPROVED', 'RF-LEDGER-DOWN', 'RF-LEDGER-RECOVERS', 'RF-ALL-OUT', 'RF-UNHEALTHY'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RF-MAINTENANCE',
  title: 'Resource facts: maintenance, paid approval, unreadable and recovering ledger, all out, and health recovery',
  async run(ctx) {
    for (const id of ids) {
      const row = rows.find(candidate => candidate.id === id);
      if (!row) return { ok: false, diff: `missing required scenario ${id}` };
      const result = await row.run({ ...ctx, universeRoot: join(ctx.universeRoot, id) });
      ctx.recorder.event('resource-facts-row', { id, ok: result.ok });
      if (!result.ok) return { ok: false, reason: result.reason, diff: `${id}: ${result.diff}` };
    }
    return { ok: true };
  },
}];
