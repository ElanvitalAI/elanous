// Reuses the original synthetic scene for NO-EDGE-IN-THE-TEXT (#56797).
// It exercises the rows door, refusal boundaries, read-back and undo in an isolated board.
import { simWorldScenarios as judgeScenarios } from '../judge/NO-EDGE-IN-THE-TEXT.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'REBUILD-PR-56814-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A second company can confirm no boundary in the pre-work text',
  async run(ctx) {
    const original = judgeScenarios.find(s => s.id === 'NO-EDGE-IN-THE-TEXT');
    if (!original) return simWorldFailure('The original NO-EDGE-IN-THE-TEXT scene is missing', ID);
    const result = await original.run(ctx);
    if (!result.ok) return simWorldFailure(`NO-EDGE-IN-THE-TEXT: ${result.diff ?? 'scene failed'}`, ID);
    ctx.recorder.event('rebuild-pr-56814.verified', { scene: original.id, seed: ctx.seed, engine: ctx.engine });
    return { ok: true };
  },
}];
