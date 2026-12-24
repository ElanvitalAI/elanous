// Run the original fleet scenes, including their independent behavioral assertions, in separate test universes.
import { join } from 'node:path';
import { simWorldScenarios as fleet } from '../fleet/subagent-code-member.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenes = [
  'BODY-WRAP-BRAIN-LIMIT', 'BODY-WRAP-CHILD-NO-SESSION', 'BODY-WRAP-CHILD-NO-SESSION-GRAPH-BREAKS',
  'BODY-WRAP-CHILD-SAME-SESSION', 'BODY-WRAP-DRIVER-MIXED-BATCH', 'BODY-WRAP-DRIVER-UNDO',
  'BODY-WRAP-GRAPH-BREAKS', 'BODY-WRAP-MAIN-CONFLICT', 'BODY-WRAP-POLICY-UNREADABLE',
  'BODY-WRAP-PUSH-NO-EFFECT', 'BODY-WRAP-PUSH-REPAIR', 'BODY-WRAP-SELF-CHECK-AFTER-REPAIR',
  'BODY-WRAP-TOOLS-OUT', 'CAPSULE-PUSH-CHECK-PROOF', 'SUBAGENT-PUSH-REPAIR',
  'SUBAGENT-PUSH-REPAIR-SESSION-GONE',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-PUSH-REFUSAL',
  title: 'Push refusal and body wrap scenes keep their behavioral checks',
  async run(ctx) {
    for (const id of scenes) {
      const scene = fleet.find(candidate => candidate.id === id);
      if (!scene) return simWorldFailure(`Missing fleet scene ${id}`);
      const result = await scene.run({ ...ctx, scenarioId: id, universeRoot: join(ctx.universeRoot, id) });
      ctx.recorder.event('fleet-scene', { id, ok: result.ok });
      if (!result.ok) return simWorldFailure(`${id}: ${result.diff}`);
    }
    return { ok: true };
  },
}];
