import { launchProofScene } from '../fleet/b9-launch-proof-reads-main.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-52053-PROOF',
  title: 'Launch proofs read the pinned current main',
  async run(ctx) { return launchProofScene(ctx.universeRoot); },
}];
