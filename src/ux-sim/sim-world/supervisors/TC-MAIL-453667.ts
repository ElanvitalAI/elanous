import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../../graph-runner/verb-catalog.js';
import { writeVerbUnitReceipt } from '../../../worker/child-work-graph.js';
import { drive, handVerbCases } from '../hands/verb-on-hand-tab.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-453667',
  title: 'Each verb receipt pairs its executing body with only the observed provider and model',
  async run(ctx) {
    const { catalog } = shippedVerbCatalog();
    if (!catalog) return { ok: false, diff: 'Missing verb catalog' };
    for (const [verb, runtime] of handVerbCases) {
      const unit = standaloneVerbUnit(catalog, verb);
      if (!unit) return { ok: false, diff: 'Missing unit for ' + verb };
      const actual = { provider: ctx.engine, model: String(ctx.seed) + '-' + verb };
      const brain = verb === 'watch' ? undefined : verb === 'remember' ? { provider: actual.provider } : actual;
      const expected = verb === 'watch' || verb === 'remember' ? null : actual;
      let paired = false;
      const result = await drive(ctx, 'completed', verb, runtime, {
        ask: 'msg:453667 Identify the body and actual brain for ' + verb,
        brain,
        inspect(root, hand) {
          if (typeof hand.childRunId !== 'string') return;
          // Replay the same persisted unit answer through the child-harness handoff writer.
          const artifactsDir = join(root, 'artifacts');
          const bodyId = 'capsule-' + verb;
          const file = writeVerbUnitReceipt({ bodyId, artifactsDir, stateRoot: root,
            graphId: unit.call.split('@')[0]!, graphRunId: hand.childRunId, verb });
          if (!file) return;
          const receipt = JSON.parse(readFileSync(join(artifactsDir, file), 'utf8'));
          ctx.recorder.event('verb.receipt', { verb, hand, receipt });
          paired = receipt.runId === hand.childRunId && receipt.verb === verb && hand.verb === verb
            && isDeepStrictEqual(hand.body, { kind: 'hand-tab', id: 'sim-' + verb })
            && isDeepStrictEqual(receipt.body, { kind: 'child-harness', id: bodyId })
            && isDeepStrictEqual(hand.actualBrain, expected) && isDeepStrictEqual(receipt.actualBrain, expected);
        },
      });
      if (!result.ok) return result;
      if (!paired) return { ok: false, diff: 'Body or resolved brain mismatch for ' + verb };
    }
    return { ok: true };
  },
}];
