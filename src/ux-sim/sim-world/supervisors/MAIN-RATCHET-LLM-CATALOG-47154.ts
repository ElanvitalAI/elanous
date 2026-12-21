import { isDeepStrictEqual } from 'node:util';
import { simWorldScenarios as guardian } from '../guardian/main-ratchet-llm-catalog-47154.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RATCHET-LLM-CATALOG-47154-ROUTED',
  title: 'Check the catalog ratchet and routed review verdicts',
  async run(ctx) {
    // Reuse the real ratchet and judge with their isolated reviewer and ledger ports.
    const guardianId = 'MAIN-RATCHET-LLM-CATALOG-47154';
    const check = guardian.find(scene => scene.id === guardianId);
    if (!check) return simWorldFailure('Missing catalog guardian');
    const observed: unknown[] = [];
    const result = await check.run({
      ...ctx,
      scenarioId: guardianId,
      recorder: {
        ...ctx.recorder,
        event(kind, data) {
          ctx.recorder.event(kind, data);
          if (kind === 'llm-catalog-literals') observed.push(data?.exitCode);
          if (kind === 'review.verdict') observed.push(data?.successes);
        },
      },
    });
    if (!result.ok) return result;

    // Wrong and absent responders must fall back. Only the matching responder wins directly.
    const expected = [0, ['gemini-neon-acp'], ['gemini-neon-acp'], ['agy-claude-acp']];
    if (!isDeepStrictEqual(observed, expected)) return simWorldFailure(JSON.stringify({ expected, observed }));
    return { ok: true };
  },
}];
