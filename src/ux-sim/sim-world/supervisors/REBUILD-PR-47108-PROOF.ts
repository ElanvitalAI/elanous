// PR #47108 rebuild: exercise the existing checklist rename boundary in isolation.
import { simWorldScenarios as renameScenes } from './goal-checklist-cell-id-rename-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-47108-PROOF',
  title: 'Checklist ID rename preserves related records and rejects collisions',
  run: (ctx) => renameScenes[0]!.run(ctx),
}];
