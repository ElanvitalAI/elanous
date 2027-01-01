import { requestConfirmation } from '../../../hitl/confirm.js';
import { requestQuestion } from '../../../hitl/question.js';
import { createAppPhoneConfirmChannel, createAppPhoneQuestionChannel } from '../../../nexus/api/hitl-phone-channel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63894-PROOF',
  title: 'Phone and other channels retain their own waits',
  async run() {
    const original = globalThis.setTimeout;
    const waits: number[] = [];
    globalThis.setTimeout = ((callback: TimerHandler, ms?: number, ...args: unknown[]) => {
      waits.push(Number(ms ?? 0));
      return original(callback, ms, ...args);
    }) as typeof setTimeout;
    try {
      const transport = { available: () => true, ring: () => {}, awaitConfirmation: async () => ({ answer: true }), awaitQuestion: async () => ({ answers: { a: 'one' } } as never), withdraw: () => {} };
      const phone = createAppPhoneConfirmChannel(transport);
      const slow = { name: 'other', waitsMs: () => 3_600_000, request: async () => true, cancel: () => {} }; // source: #63894
      const confirm = await requestConfirmation({ prompt: 'Proceed?', channels: [phone, slow] });
      if (!confirm.answer || Math.max(...waits) !== 3_600_000) return simWorldFailure('longer channel wait lost', String(waits)); // source: #63894
      waits.length = 0;
      const question = await requestQuestion({ request: { questions: [{ id: 'a', question: 'Which?', options: [{ label: 'one', description: '' }] }] } as never, channels: [createAppPhoneQuestionChannel(transport)] });
      if (question.channel !== 'phone' || Math.max(...waits) !== 600_000) return simWorldFailure('phone question wait changed', String(waits)); // source: #63894
      waits.length = 0;
      await requestConfirmation({ prompt: 'Proceed?', channels: [phone], timeoutMs: 1_000 }); // source: #63894
      if (Math.max(...waits) !== 1_000) return simWorldFailure('explicit timeout ignored', String(waits)); // source: #63894
      return { ok: true };
    } finally { globalThis.setTimeout = original; }
  },
}];