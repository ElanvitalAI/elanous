import { bodyRoomScene } from './GOAL-GUARDIAN-BODY-ROOM-TABLE-PROOF.js';
import { simWorldScenarios as ledgerScenarios } from '../ops/ledger-writes-only-real-changes.js';
import type { SimWorldScenario } from '../types.js';

/** PR #54923: retain moving measurements without turning them into ledger history,
 * while preserving body-room decisions at their open, closed and unknown boundaries. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-54923-PROOF',
  title: 'Held host measurements and guardian body-room boundaries',
  async run(ctx) {
    const ledger = await ledgerScenarios[0]!.run(ctx);
    if (!ledger.ok) return ledger;
    for (const edge of ['shut', 'open', 'old', 'unmeasured'] as const) {
      await bodyRoomScene(ctx.universeRoot, edge);
    }
    return { ok: true };
  },
}];
