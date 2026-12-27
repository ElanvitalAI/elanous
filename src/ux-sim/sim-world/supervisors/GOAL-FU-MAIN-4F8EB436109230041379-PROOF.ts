import { join } from 'node:path';
import { guardianRenewalProof } from './GOAL-CRED-RENEW-GUARDIAN-CALLER-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-4F8EB436109230041379-PROOF',
  title: 'Guardian renewal proof matches the missing-recipe repair outcome',
  async run(ctx) {
    const result = await guardianRenewalProof(join(ctx.universeRoot, 'guardian-renewal'));
    const expected = {
      calls: ['state', 'open', 'capture'],
      outcomes: ['site:manual.example:key:repair', 'site:oauth.example:key:skipped', 'site:renew.example:API_KEY:stored'],
      renewed: true, handoffs: 1, leaked: false,
    };
    ctx.recorder.event('guardian-renewal-recovery', { seen: result.seen, proofPassed: result.ok });
    if (!result.ok || JSON.stringify(result.seen) !== JSON.stringify(expected)) {
      return simWorldFailure(JSON.stringify({ seen: result.seen, expected, proofPassed: result.ok }), 'Guardian renewal proof mismatch');
    }
    return { ok: true };
  },
}];
