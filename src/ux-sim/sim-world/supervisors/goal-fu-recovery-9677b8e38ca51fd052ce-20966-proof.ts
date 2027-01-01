import { approveReference, approvedReferences, referenceText, revokeReference } from '../../../design/approved-references.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// CAUSE: src/ux-sim/sim-world/supervisors/product-promise-3d2ebead-19465-1-rest-w4.ts — the recovery could not run because the referenced REST-W4 SimKit scene, pack row, and expect row were never shipped; the existing product repair is present but its required proof entry is absent.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-9677B8E38CA51FD052CE-20966-PROOF',
  title: 'Approved design references reject substituted boards',
  async run(ctx) {
    setTestStateRoot(ctx.universeRoot);
    try {
      const scope = { spaceId: 'space-a', projectRoot: '/project-a' };
      approveReference(scope, 'approved', 'poster', '2026-01-01');
      const ids = approvedReferences(scope, 'poster');
      const substituted = createDesignBoard({
        id: 'different', projectId: 'project-a', title: 'Wrong board',
        updatedAt: '2026-01-01', activeDevice: 'web',
      });
      const refused = referenceText(ids, () => substituted);
      const mismatchRefused = refused.text === ''
        && JSON.stringify(refused.missing) === '["approved"]'
        && refused.used.length === 0;
      if (!mismatchRefused) return simWorldFailure('approved identity accepted a substituted board');

      const otherScope = approvedReferences({ ...scope, spaceId: 'space-b' }, 'poster');
      const otherUse = approvedReferences(scope, 'other');
      const otherProject = approvedReferences({ ...scope, projectRoot: '/project-b' }, 'poster');
      if (otherScope.length !== 0 || otherUse.length !== 0 || otherProject.length !== 0)
        return simWorldFailure('approval escaped its scope');

      revokeReference(scope, 'approved', 'poster');
      if (approvedReferences(scope, 'poster').length !== 0)
        return simWorldFailure('revoked reference remained');

      ctx.recorder.event('approved-reference-identity', {
        mismatchRefused: true,
        scopeIsolated: true,
        revokedReferenceRemoved: true,
      });
      return { ok: true };
    } finally {
      setTestStateRoot(null);
    }
  },
}];
