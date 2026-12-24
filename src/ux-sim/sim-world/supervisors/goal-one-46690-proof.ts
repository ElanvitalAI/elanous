import { simWorldScenarios as desktopScenes } from '../desktop/win-git-worktree-scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-46690-PROOF',
  title: 'Commit entry point selects Windows Git and arguments',
  async run(ctx) {
    for (const scene of desktopScenes) {
      const result = await scene.run({ ...ctx, world: 'desktop', scenarioId: scene.id });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
