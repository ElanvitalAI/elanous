// PR #49805 changed renewal body selection: secret-class score 1 is a path hit,
// not a recorded leak. Review disposition: close this path-triggered follow-up
// without a product change. The policy lists local discovery files; selection pins
// the authenticated loopback bridge for the attempt, passes secret references
// rather than values, checks approval and origin, suppresses bridge errors and
// stores only driver/instance metadata in the renewal ledger. The synthetic replay
// checks pinning, denial, retries, recovery and a secret canary in ledger rows.
// This is not a verdict on an independently reported finding or on a compromised
// local bridge/discovery directory, which are outside this change's trust boundary.
import assert from 'node:assert/strict';
import { scorePostLandReview } from '../../../land-graph/post-land-security-fu.js';
import { selectRenewalBody } from '../../../res-policy/renewal-body.js';
import { proveRenewalBody } from '../supervisors/GOAL-CRED-RENEW-BODY-BY-POLICY-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49805-PROOF',
  title: 'Credential renewal security review',
  async run(ctx) {
    try {
      // Scoring is classification, not proof of a vulnerability.
      assert.equal(scorePostLandReview({ securityFindings: ['secret:src/res-policy/credential-renewal.ts'] }, { secret: 1 }), 1);
      // An unrelated malformed configuration remains rejected before any bridge I/O.
      assert.throws(() => selectRenewalBody({ browser: { drivers: [] } }), /Invalid credential renewal browser\.drivers policy/);
      // Real renewal entry, synthetic vault and browser: pins the authenticated bridge,
      // rejects denied/unavailable bodies, prevents retries, and checks ledger redaction.
      await proveRenewalBody(ctx.universeRoot);
      return { ok: true };
    } catch (error) {
      return simWorldFailure('renewal security evidence failed', String(error));
    }
  },
}];
