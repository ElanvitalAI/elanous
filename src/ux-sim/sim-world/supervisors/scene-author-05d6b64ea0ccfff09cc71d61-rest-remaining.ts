// Pin the delivered diagnostics and the real non-spot remote delivery proof together.
import { simWorldScenarios as existingProof } from './goal-fail-struct-245a0989269bf2f332fb-6370-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-05D6B64EA0CCFFF09CC71D61-REST-REMAINING',
  title: 'A stale worker receives the installation commit and canary diagnostics stay intact',
  async run(ctx) {
    const events: string[] = [];
    let delivery: unknown;
    const recorder = { ...ctx.recorder, event(kind: string, data: Record<string, unknown>) {
      if (kind === 'canary.diagnostic') events.push(String(data.check));
      if (kind === 'canary.remote-delivery') delivery = data.observed;
      ctx.recorder.event(kind, data);
    } };
    const result = await existingProof[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const expected = ['existing-draft-verified-commit', 'harvested-parent', 'harvested-changed-paths', 'non-done-preserved'];
    if (JSON.stringify(events) !== JSON.stringify(expected)) return simWorldFailure('existing diagnostics unchanged', JSON.stringify(events));
    if (JSON.stringify(delivery) !== JSON.stringify([true, true, 'S10', 'ok', true, 99])) {
      return simWorldFailure('stale worker receives commit and canary completes', JSON.stringify(delivery));
    }
    return { ok: true };
  },
}];
