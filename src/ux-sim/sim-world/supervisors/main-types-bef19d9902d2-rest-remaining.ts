import { withoutFinalSupplement } from '../../../core-turn/final-supplement.js';
import { simWorldScenarios as priorScenarios } from './goal-main-types-bef19d9902d2-proof.js';
import { simWorldScenarios as originalProof } from './goal-main-types-bef19d9902d2-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-BEF19D9902D2-REST-REMAINING',
  title: 'Reported type repairs remain in place and unrelated answers remain intact',
  async run(ctx) {
    // Run the already delivered type diagnostic and behavior evidence unchanged.
    const prior = priorScenarios[0];
    if (!prior || prior.id !== 'GOAL-MAIN-TYPES-BEF19D9902D2-PROOF') return simWorldFailure('prior proof missing');
    const result = await prior.run(ctx);
    if (!result.ok) return result;
    // Exercise the actual entry point with a separate literal input, including repeated use.
    const input = [{ role: 'assistant' as const, content: 'Hello\ncheck' }];
    const added = { answer: 'Hello', supplement: '\ncheck', finalText: 'Hello\ncheck' };
    const once = withoutFinalSupplement(input, added);
    const twice = withoutFinalSupplement(once, added);
    if (JSON.stringify(once) !== '[{"role":"assistant","content":"Hello"}]') return simWorldFailure('synthetic answer was not cleaned', JSON.stringify(once));
    if (JSON.stringify(twice) !== '[{"role":"assistant","content":"Hello"}]') return simWorldFailure('repeat changed the answer', JSON.stringify(twice));
    ctx.recorder.event('remaining-types-proof', { answer: 'Hello', repeated: true });

    const original = originalProof[0];
    if (!original) return simWorldFailure('original type proof missing');
    const proof = await original.run(ctx);
    if (!proof.ok) return proof;
    const unrelatedInput = [{ role: 'assistant' as const, content: 'A different answer' }];
    const unrelatedResult = withoutFinalSupplement(unrelatedInput, { answer: 'answer', supplement: '\nchecks', finalText: 'answer\nchecks' });
    if (JSON.stringify(unrelatedResult) !== '[{"role":"assistant","content":"A different answer"}]') {
      return simWorldFailure('unrelated answer changed', JSON.stringify(unrelatedResult));
    }
    ctx.recorder.event('preserved-unrelated-answer', { content: unrelatedResult[0]?.content });
    return { ok: true };
  },
}];
