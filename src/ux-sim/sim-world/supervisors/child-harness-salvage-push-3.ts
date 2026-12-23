import { salvagePushScene } from '../fleet/child-harness-salvage-push.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-SALVAGE-PUSH-3-PROOF',
  title: 'Supervisors retain the fleet salvage handoff across registry restart',
  run: salvagePushScene.run,
}, {
  id: 'CHILD-HARNESS-SALVAGE-PUSH-3',
  title: 'Synthetic salvage exits survive fleet collection and restart',
  async run(ctx) {
    const restarts: unknown[] = [];
    const outcome = await salvagePushScene.run({
      ...ctx,
      recorder: { ...ctx.recorder, event(kind, data) {
        ctx.recorder.event(kind, data);
        if (kind === 'salvage.restart') restarts.push(data);
      } },
    });
    if (!outcome.ok) return outcome;
    const expected = [
      { seedId: 'done-needs-artifact-push-ok', state: 'done', draft: true },
      { seedId: 'done-needs-artifact-push-fail', state: 'failed', draft: false },
      { seedId: 'toolcap-push-ok', state: 'failed', draft: true },
      { seedId: 'toolcap-push-fail', state: 'failed', draft: false },
    ];
    if (JSON.stringify(restarts) !== JSON.stringify(expected)) {
      return { ok: false, diff: `Expected restart handoffs ${JSON.stringify(expected)}, got ${JSON.stringify(restarts)}` };
    }
    return { ok: true };
  },
}];
