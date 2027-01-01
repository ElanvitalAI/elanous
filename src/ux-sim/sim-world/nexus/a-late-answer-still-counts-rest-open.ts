// Partial: explain a callback that no longer has an in-process waiter.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { handleHitlCallback } from '../../../nexus/api/meta-api.js';
import { createHitlPendingCallbacks } from '../../../nexus/api/hitl-runtime.js';
import { createTelegramSurfaceHitl } from '../../../hitl/telegram-surface-hitl.js';
import type { TelegramBot, TgCallbackQuery } from '../../../telegram.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-LATE-ANSWER-STILL-COUNTS-REST-OPEN',
  title: 'A closed callback explains why it cannot continue',
  async run() {
    const pending = createHitlPendingCallbacks();
    const waiting = pending.awaitCallback('closed');
    pending.shutdown();
    strictEqual(await waiting, null);
    const response = await handleHitlCallback(new Request('http://localhost/v1/hitl/callback/closed', {
      method: 'POST', body: JSON.stringify({ answer: true }),
    }), 'closed', { noAuth: true, hitlPending: pending });
    strictEqual(response.status, 404);
    deepStrictEqual(await response.json(), {
      error: 'no_pending_request', requestId: 'closed',
      message: 'No matching request is waiting for this answer. No work was started; please ask again.',
    });
    deepStrictEqual(pending.pending(), []);

    const sent: string[] = [];
    const acks: string[] = [];
    let callback: ((q: TgCallbackQuery) => Promise<void> | void) | undefined;
    const bot = {
      onCallbackQuery(handler: (q: TgCallbackQuery) => Promise<void> | void) { callback = handler; return () => {}; },
      async sendInlineKeyboard(_chat: number, _text: string, buttons: Array<Array<{ data: string }>>) {
        sent.push(buttons[0]![0]!.data);
        return { messageId: sent.length };
      },
      async answerCallbackQuery(_id: string, opts: { text?: string }) { acks.push(opts.text ?? ''); },
      async editMessageText() {},
      async clearMessageReplyMarkup() {},
    } as unknown as TelegramBot;
    const channel = createTelegramSurfaceHitl(bot).questionChannelForChat(7);
    const question = (id: string) => ({ id, header: id, question: id, options: [{ label: 'One', description: '' }], includeOther: false });
    const result = channel.ask({ questions: [question('first'), question('second')] });
    await new Promise(resolve => setTimeout(resolve, 0));
    const firstTap = sent[0]!;
    const tap = async (data: string) => { await callback!({ id: 'tap', userId: 1, data } as TgCallbackQuery); };
    await tap(firstTap);
    await tap(firstTap);
    strictEqual(acks.at(-1), 'This question is no longer current; please answer the current question.');
    await tap(sent[1]!);
    deepStrictEqual(await result, { answers: { first: 'One', second: 'One' } });
    await tap(firstTap);
    strictEqual(acks.at(-1), 'This question is no longer open; please ask again.');
    return { ok: true };
  },
}];
