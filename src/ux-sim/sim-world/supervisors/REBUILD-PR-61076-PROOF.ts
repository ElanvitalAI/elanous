// Proof scene for PR #61076's W3 boundary. Keep the behavior exercised by the
// source case scene so the proof remains pinned to the real fleet-conductor path.
import { simWorldScenarios as sourceScenarios } from './case-repair-ea86b739-5347-1-rest-w3.js';
import type { SimWorldScenario } from '../types.js';

const source = sourceScenarios[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61076-PROOF',
  title: 'W3 landing-lane repair boundary remains pinned',
  async run(ctx) {
    return source.run(ctx);
  },
}];
