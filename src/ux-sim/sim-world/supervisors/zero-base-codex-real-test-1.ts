import { validateRealRunReceipt } from '../../../self-implement/zero-base-codex-real-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ZERO-BASE-CODEX-REAL-TEST-1',
  title: 'Only complete test-account real-run receipts satisfy the acceptance contract',
  async run(ctx) {
    const synthetic = validateRealRunReceipt({ source: 'synthetic', runs: [] });
    const incomplete = validateRealRunReceipt({ source: 'real', runs: [] });
    const ok = synthetic.length > 0 && incomplete.length > 0;
    ctx.recorder.event('real-run-receipt', { synthetic, incomplete });
    return { ok, diff: ok ? '' : 'incomplete or synthetic receipt accepted', reason: ok ? 'both rejected' : 'validator accepted invalid receipt' };
  },
}];
