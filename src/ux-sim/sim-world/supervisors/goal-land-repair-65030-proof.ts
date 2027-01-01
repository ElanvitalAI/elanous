import { join } from 'node:path';
import { readMergeBaseDiagnostics } from '../../../../scripts/ci-typecheck-changed.js';
import { simWorldScenarios as slotScene } from './case-repair-2d227344-19086-1-rest-w4.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65030-PROOF',
  title: 'Unmeasured type checks remain unmeasured beside the baseline guard',
  async run(ctx) {
    const slot = await slotScene[0]!.run(ctx);
    if (!slot.ok) return { ok: false, diff: `Slot and contract path: ${slot.diff}` };
    const baseline = readMergeBaseDiagnostics('unused', 'tsc --noEmit -p tsconfig.gate-roots.missing.json', join(ctx.universeRoot, 'missing'));
    if (!('unavailable' in baseline) || !baseline.unavailable.includes('Affected config unavailable:')) {
      return { ok: false, diff: `Missing affected configuration did not fail closed: ${JSON.stringify(baseline)}` };
    }
    ctx.recorder.event('baseline-missing', { unavailable: true });
    return { ok: true };
  },
}];
