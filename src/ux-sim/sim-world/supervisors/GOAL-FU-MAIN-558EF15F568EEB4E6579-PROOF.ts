import { join } from 'node:path';
import { cleanupReceiptScene } from '../fleet/subagent-cleanup-receipt.js';
import type { SimWorldScenario } from '../types.js';

// Main was already green; there is no repair to remove and no mutation result to claim.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-558EF15F568EEB4E6579-PROOF',
  title: 'The light subagent cleanup receipt matches the disk',
  async run(ctx) {
    const result = await cleanupReceiptScene(join(ctx.universeRoot, 'light'), 'light');
    ctx.recorder.event('cleanup-receipt-main-green', { ...result, repairRemoval: 'not-measured' });
    return result.ok ? { ok: true } : { ok: false, reason: 'folder receipt mismatch', diff: JSON.stringify(result) };
  },
}];
