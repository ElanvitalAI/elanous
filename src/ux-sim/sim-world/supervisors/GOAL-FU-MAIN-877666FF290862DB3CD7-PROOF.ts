import { simWorldScenarios as onboardScenarios } from '../fleet/spot-onboard-spot-hosts.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the original real CLI entry and fake devices: its literal assertions include the
// SSH first-note store and the call sequences changed by FU-MAIN-877666FF290862DB3CD7.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-877666FF290862DB3CD7-PROOF',
  title: 'The spot onboarding fixture reaches its real CLI and checks its call sequences',
  async run(ctx) {
    const scenario = onboardScenarios.find(row => row.id === 'SPOT-ONBOARD-SPOT-HOSTS');
    if (!scenario) return { ok: false, diff: 'spot onboarding scene is missing' };
    const result = await scenario.run(ctx);
    ctx.recorder.event('spot-onboard-proof', { expected: true, observed: result.ok, diff: result.ok ? null : result.diff });
    return result.ok === true ? { ok: true } : { ok: false, diff: `spot onboarding scene failed: ${result.diff}` };
  },
}];
