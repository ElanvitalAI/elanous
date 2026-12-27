// Verify the registered placement scene's D handoff and the original no-room cases through the shipped owner graph.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerScene, simWorldScenarios as placement } from '../land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.js';
import { simWorldScenarios as noRoom } from './REPAIR-NO-ROOM-NOT-COUNTED.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-REPAIR-NO-ROOM-NOT-COUNTED',
  title: 'Repair refusal handoff and no-room regression through the owner',
  async run(ctx) {
    // Run both registered scenes, preserving their complete assertions, not just their verdict labels.
    const placementResult = await placement[0]!.run(ctx);
    if (!placementResult.ok) return { ...placementResult, reason: `placement: ${placementResult.reason}` };
    const noRoomResult = await noRoom[0]!.run(ctx);
    if (!noRoomResult.ok) return { ...noRoomResult, reason: `no-room: ${noRoomResult.reason}` };
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fu-repair-placement-'));
    try {
      const { observed } = await ownerScene(root);
      const actual = { first: observed.tick0.d, second: observed.tick1.d, later: observed.tick3.d, handedRows: observed.tick6.dHandedRows };
      const expected = {
        first: { owner: 'handoff', launches: 0, card: 'handed' },
        second: { owner: 'assigned', launches: 0, card: 'handed', handedRows: 1, notices: [{ to: 'OP', refused: true, why: true }] },
        later: { owner: 'assigned', launches: 0 }, handedRows: 1,
      };
      ctx.recorder.event('repair.fu-handoff', { actual });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'D handoff differs', diff: JSON.stringify({ actual, expected }) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
