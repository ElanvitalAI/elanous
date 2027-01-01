import { simWorldScenarios as landScenarios } from '../land/weave-direct-land-git-test-reads-both.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-60625-PROOF',
  title: 'Direct landing reads Weave and old-form graphs at every gate',
  async run(ctx) {
    // The existing scene runs the real direct-land test, including both graph
    // formats, the successful merge, and refusal at each failing guard.
    const original = landScenarios.find(s => s.id === 'WEAVE-DIRECT-LAND-GIT-TEST-READS-BOTH');
    if (!original) return simWorldFailure('Original direct-land scene is missing', 'Original direct-land scene is missing');
    return original.run(ctx);
  },
}];
