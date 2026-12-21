import { simWorldScenarios as runtimeScenes } from '../ops/doctor-remedy-cli-runtime-match.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the signed mirror fixture: it invokes the real Commander entry, checks
// the selected archive and exercises the empty-pin boundary after a cache hit.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DOCTOR-REMEDY-CLI-RUNTIME-MATCH-PROOF',
  title: 'Windows doctor remedy selects the pinned runtime and refuses an empty pin',
  run: ctx => runtimeScenes[0]!.run(ctx),
}];
