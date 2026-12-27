// STOPPED-PREPARING-KEEPS-NO-FALSE-ANSWER — A stopped preparation reopens as Stopped here only.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { researchTurnForGrounding, runResearchQuestionLadder } from '../../../auto-research/research-turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STOPPED-PREPARING-KEEPS-NO-FALSE-ANSWER',
    title: "A stopped preparation reopens as Stopped here only",
    async run(ctx) {
      const controller = new AbortController();
      let preparationStarted!: () => void;
      const started = new Promise<void>(resolve => { preparationStarted = resolve; });
      const pending = runResearchQuestionLadder('What is the market outlook next year?', {
        signal: controller.signal,
        generatePreparation: async (_prompt, signal) => {
          preparationStarted();
          await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
          return '{}';
        },
      });
      await started;
      controller.abort(new Error('user stopped while preparing'));
      const research = await pending;
      const answer = researchTurnForGrounding(research).output;
      const conversationPath = join(ctx.universeRoot, 'reopened-conversation.json');
      writeFileSync(conversationPath, JSON.stringify([
        { role: 'user', content: 'What is the market outlook next year?' },
        { role: 'assistant', content: answer },
      ]));
      const reopened = JSON.parse(readFileSync(conversationPath, 'utf8')) as Array<{ role: string; content: string }>;
      const reopenedAnswer = reopened.find(message => message.role === 'assistant')?.content ?? '';
      const checks = [
        { name: 'stopped-line', pass: reopenedAnswer === 'Stopped here', expected: 'Stopped here', observed: reopenedAnswer },
        { name: 'no-refusal', pass: !reopenedAnswer.includes('외부 검색을 사용할 수 없거나')
          && !reopenedAnswer.includes('external search is unavailable'), expected: 'no refusal fallback', observed: reopenedAnswer },
      ];
      for (const check of checks) ctx.recorder.event('STOPPED-PREPARING-KEEPS-NO-FALSE-ANSWER.check', check);
      const failed = checks.find(check => !check.pass);
      if (failed) return simWorldFailure(`${failed.name}: expected ${failed.expected}, observed ${failed.observed}`);
      ctx.recorder.event('STOPPED-PREPARING-KEEPS-NO-FALSE-ANSWER.reopened', { answer: reopenedAnswer });
      return { ok: true };
    },
  },
];
