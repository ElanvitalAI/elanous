import { formLandRepairUnits } from '../../../kit/elan-organ/form-source.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { existingLandRepair } from '../../../kit/fleet-conductor/external-goal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-ONE-GOAL-PER-PR',
  title: 'A claimed board cell with recent evidence owns its PR repair before the conductor routes it',
  async run(ctx) {
    const spec = loadOrgans().find(organ => organ.name === 'land-repair')?.spec;
    if (!spec) return { ok: false, diff: 'land-repair organ spec missing' };
    const at = '2026-12-12T06:00:00Z';
    const head = '123456789abc123456789abc123456789abc1234';
    const boardIds = new Map([['LAND-REPAIR-51', { claimedAt: at, evidenceAt: at }]]);
    const result = await formLandRepairUnits(spec, new Date(at), {
      rows: () => [51, 52, 53, 54].map(pr => ({
        at, pr, head, cls: 'review-must-fix', why: 'review failed', nextOwner: null,
      })),
      laneTouched: () => new Set(),
      tried: () => new Set(),
      existingRepair: (pr, oid) => existingLandRepair(boardIds, {}, 'LAND-REPAIR-', pr, oid, { now: new Date(at), windowMin: spec.form.repairProgressMin }),
      greenReceipt: () => null,
      pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }),
    });
    const units = result.units.map(unit => unit.id);
    ctx.recorder.event('repair-formation', { units, skipped: result.skipped });
    if (!result.form || units.join(',') !== '52,53,54' || result.skipped[0]?.why !== 'repair already owned by LAND-REPAIR-51')
      return { ok: false, reason: 'board-owned PR was not pinned', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
