import { proveRenewalBody } from '../supervisors/GOAL-CRED-RENEW-BODY-BY-POLICY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RENEWAL-GRAPH-READERS-KNOW-THE-NEW-FORM',
  title: 'Shipped renewal graph starts, records, and hands off blocked renewal',
  async run(ctx) {
    try {
      await proveRenewalBody(ctx.universeRoot);
      ctx.recorder.event('credential-renewal', { synthetic: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
