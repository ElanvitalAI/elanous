import assert from 'node:assert/strict';
import { createOfficeRolloutEntry, type OfficeRolloutPlan } from '../../../domains/office-rollout-card';
import { attachTelegramOfficeRollout } from '../../../telegram-office-rollout';
import type { TelegramBot } from '../../../telegram';
import type { SimWorldScenario } from '../types';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-50011-PROOF',
  title: 'Reject callbacks for unsent rollout cards',
  async run(ctx) {
    try {
      const plan: OfficeRolloutPlan = {
        id: '00000000-0000-4000-8000-000000000001',
        targets: [{ handle: 'fixture', reachable: true }], expectedMinutes: 1, humanSteps: [],
      };
      let starts = 0;
      const entry = createOfficeRolloutEntry({
        readPlan: async () => plan,
        startOnce: async () => { starts++; return { runId: 'fixture-run' }; },
      });
      const card = await entry.preview();
      let callback: Parameters<TelegramBot['onCallbackQuery']>[0] = async () => {};
      let sent = false;
      const answers: string[] = [];
      const telegram = attachTelegramOfficeRollout({
        isOwnerAllowed: id => id === 1,
        onCallbackQuery: handler => { callback = handler; return () => {}; },
        sendInlineKeyboard: async () => sent ? { messageId: 3 } : undefined,
        answerCallbackQuery: async (_id, options) => { answers.push(options?.text ?? ''); },
      } as Parameters<typeof attachTelegramOfficeRollout>[0], { userId: 1, chatId: 2 }, entry);
      const q = { id: 'callback', data: `rollout:start:${plan.id}`, userId: 1, chatId: 2 };
      await callback(q);
      assert.equal(starts, 0, 'an unpresented plan must not start');
      assert.equal(answers.length, 0, 'an unpresented plan must not be dispatched');
      await telegram.present(card);
      await callback(q);
      assert.equal(starts, 0, 'a failed send must not register a message');
      assert.equal(answers.length, 0);
      sent = true;
      await telegram.present(card);
      await callback(q);
      await callback({ ...q, messageId: 4 });
      assert.equal(starts, 0, 'missing or wrong message id must not start');
      await callback({ ...q, messageId: 3 });
      assert.equal(starts, 1, 'the sent card must remain usable');
      assert.equal(answers.length, 1);
      assert.ok(answers[0]?.includes('fixture-run'));
      telegram.detach();
      ctx.recorder.event('office.rollout.callback-guard', { unpresented: 'rejected', failedSend: 'rejected', sent: 'started' });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'rollout callback guard mismatch', diff: String(error) };
    }
  },
}];
