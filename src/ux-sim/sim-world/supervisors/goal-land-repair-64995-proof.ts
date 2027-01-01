import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gateChangedFiles } from '../../../self-implement/seams.js';
import { simWorldScenarios as gate } from './goal-fu-recovery-ae1e1fe89e4dd52adc33-20743-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64995-PROOF',
  title: 'Diverged gate scope and failed comparisons remain distinct',
  async run(ctx) {
    const result = await gate[0]!.run(ctx);
    if (!result.ok) return result;
    const missingRepo = mkdtempSync(join(ctx.universeRoot, 'comparison-unavailable-'));
    try {
      const comparison = gateChangedFiles(missingRepo, 'missing-base');
      if (comparison.comparisonBaseStatus !== 'comparison-failed') {
        const reason = `Unexpected failed comparison: ${JSON.stringify(comparison)}`;
        return { ok: false, reason, diff: reason };
      }
      ctx.recorder.event('comparison-failure', { status: comparison.comparisonBaseStatus });
      return { ok: true };
    } finally {
      rmSync(missingRepo, { recursive: true, force: true });
    }
  },
}];
