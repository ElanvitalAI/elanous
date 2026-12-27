import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as memoryScenes } from '../memory/context-memory-upgrade.js';

const sceneIds = [
  'CONTEXT-MEMORY-UPGRADE-CONTINUITY',
  'CONTEXT-MEMORY-UPGRADE-OP-EVAL-5',
  'CONTEXT-MEMORY-UPGRADE-FAULTS',
] as const;

const detailOf = (outcome: SimWorldScenarioOutcome): string => {
  if (outcome.ok) return 'ok';
  return `${outcome.reason}${outcome.diff ? `: ${outcome.diff}` : ''}`;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56332-PROOF',
  title: 'The repaired context-memory-upgrade head keeps all three green behaviours behind the supervisor real door',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    for (const id of sceneIds) {
      const scene = memoryScenes.find(candidate => candidate.id === id);
      if (!scene) return { ok: false, reason: 'missing-memory-scene', diff: id };
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return { ok: false, reason: `memory-scene-failed:${id}`, diff: detailOf(outcome) };
    }
    ctx.recorder.event('land.repair.56332', { scenes: sceneIds, head: 'same-head', verdict: 'green' });
    return { ok: true };
  },
}];
