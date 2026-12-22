import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as homes } from './codex-account-home.js';
import { simWorldScenarios as burns } from './codex-credit-burn.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CODEX-CREDIT-BURN-ALERT-AND-PAD-ACCOUNT-ROTATION-PROOF', title: 'Account admission, burn protection and measured hourly usage',
  async run(ctx) { for (const scene of [...homes, ...burns]) { const r = await scene.run(ctx); if (!r.ok) return r; } return { ok: true }; },
}];
