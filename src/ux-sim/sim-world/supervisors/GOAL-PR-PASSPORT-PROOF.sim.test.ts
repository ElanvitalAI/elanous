import { describe, expect, test } from 'bun:test';
import { buildPrPassport, renderPrPassport } from '../../../worker/pr-passport.js';

describe('supervisors/REBUILD-PR-49143-PROOF', () => {
  test('[OP] shares PR handoff and overlap context at worker startup', () => {
    const repair = {
      id: 'REBUILD-PR-49143-PROOF',
      pr: 49143,
      files: ['src/worker/fleet-batch.ts', 'src/ux-sim/sim-world/supervisors/GOAL-PR-PASSPORT-PROOF.sim.test.ts'],
      handoffIn: 'Rebuild the intent of PR #49143 from main; preserve the source branch.',
      handoffRef: 'PR #49143 at 62895830cd359c3edc61e4c1e99a12307ce9e74d',
    };
    const peer = { id: 'scene-supervisor', files: ['src/worker/fleet-batch.ts'] };

    const brief = renderPrPassport(buildPrPassport(repair, [repair, peer], {}));
    expect(brief).toContain('source PR: #49143');
    expect(brief).toContain('handoff: Rebuild the intent of PR #49143 from main; preserve the source branch.');
    expect(brief).toContain('handoff ref: PR #49143 at 62895830cd359c3edc61e4c1e99a12307ce9e74d');
    expect(brief).toContain('overlap files: src/worker/fleet-batch.ts');
    expect(brief).toContain('overlap goals: scene-supervisor');
  });
});
