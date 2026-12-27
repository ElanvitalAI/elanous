import { withoutFinalSupplement } from '../../../core-turn/final-supplement.js';
import { simWorldScenarios as source } from './main-types-bef19d9902d2-rest-remaining.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58655-PROOF',
  title: 'Remaining type proof and final supplement boundaries',
  async run(ctx) {
    const original = source.find(scenario => scenario.id === 'MAIN-TYPES-BEF19D9902D2-REST-REMAINING');
    if (!original) return simWorldFailure('remaining type scenario missing');
    const outcome = await original.run(ctx);
    if (!outcome.ok) return outcome;

    const added = { answer: 'answer', supplement: '\nchecks', finalText: 'answer\nchecks' };
    const messages = [
      { role: 'assistant' as const, content: 'answer\nchecks' },
      { role: 'user' as const, content: 'next' },
      { role: 'assistant' as const, content: 'different answer\nchecks' },
    ];
    if (withoutFinalSupplement(messages, added) !== messages) return simWorldFailure('nonmatching last answer changed');
    if (withoutFinalSupplement(messages, null) !== messages) return simWorldFailure('null supplement changed messages');
    if (withoutFinalSupplement(messages, { ...added, supplement: '' }) !== messages) return simWorldFailure('empty supplement changed messages');
    const matching = [...messages.slice(0, 2), { role: 'assistant' as const, content: added.finalText }];
    const cleaned = withoutFinalSupplement(matching, added);
    const expected = [...matching.slice(0, 2), { role: 'assistant', content: added.answer }];
    if (JSON.stringify(cleaned) !== JSON.stringify(expected)) return simWorldFailure('last assistant boundary changed', JSON.stringify(cleaned));
    ctx.recorder.event('rebuild-58655-boundaries', { nonmatching: true, absent: true, lastAssistantOnly: true });
    return { ok: true };
  },
}];
