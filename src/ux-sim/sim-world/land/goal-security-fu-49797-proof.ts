// SECURITY-FU-49797: #49797's path score is a secret-class path match, not a reported
// concrete leak. Review and residual scope are documented in 내부 문서 `SECURITY-FU-49797`.
import { join } from 'node:path';
import { security4Hits } from '../../../judge-butler/done-when.js';
import { guardianRenewalProof } from '../supervisors/GOAL-CRED-RENEW-GUARDIAN-CALLER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49797-PROOF',
  title: 'Guardian renewal respects the secret approval boundary',
  async run(ctx) {
    const files = [
      'graphs/loop-agents/guardian/homeostasis/credential-expiry.yaml',
      'src/kit/homeostasis/live.ts', 'src/kit/homeostasis/playbook.ts',
      'src/ux-sim/sim-world/supervisors/GOAL-CRED-RENEW-GUARDIAN-CALLER-PROOF.ts',
    ];
    const hits = security4Hits(files);
    const { seen } = await guardianRenewalProof(join(ctx.universeRoot, 'approved'));
    const denied = (await guardianRenewalProof(join(ctx.universeRoot, 'denied'), false, true)).seen;
    const checks = {
      'scored secret path': JSON.stringify(hits) === JSON.stringify(['secret:graphs/loop-agents/guardian/homeostasis/credential-expiry.yaml', 'secret:src/ux-sim/sim-world/supervisors/GOAL-CRED-RENEW-GUARDIAN-CALLER-PROOF.ts']),
      'synthetic renewal reaches the browser once': JSON.stringify(seen.calls) === JSON.stringify(['state', 'open', 'capture']),
      'other credentials retain their outcomes': JSON.stringify(seen.outcomes) === JSON.stringify([
        'site:manual.example:key:repair', 'site:oauth.example:key:skipped', 'site:renew.example:API_KEY:stored',
      ]),
      'synthetic secret stored and not disclosed in cards or audit': seen.renewed === true && seen.leaked === false,
      'manual renewal hands off once': seen.handoffs === 1,
      'unapproved secret is not captured': JSON.stringify(denied.calls) === JSON.stringify(['state']) && denied.renewed === false && denied.leaked === false && denied.outcomes.includes('site:renew.example:API_KEY:handoff'),
    };
    ctx.recorder.event('security-fu-49797.replay', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: failed.join('; '), diff: JSON.stringify({ hits, seen, denied }) } : { ok: true };
  },
}];
