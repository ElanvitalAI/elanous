// Partial evidence: decision button data must never be silently changed on its way to Telegram.
import { strictEqual, rejects } from 'node:assert';
import { TelegramBot } from '../../../telegram.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-TELEGRAM-CARD',
  title: 'Telegram rejects oversized button data',
  async run(ctx) {
    const requests: Array<{ method: string; body: Record<string, unknown> }> = [];
    const bot = new TelegramBot({ token: '123:synthetic', allowedUsers: [42], onMessage: async () => {},
      perChatGapMs: 0,
      fetchImpl: (async (url, init) => {
        requests.push({ method: String(url).split('/').at(-1)!, body: JSON.parse(String(init?.body)) });
        return Response.json({ ok: true, result: { message_id: 7 } });
      }) as typeof fetch });
    // Telegram Bot API callback_data is 1–64 bytes, not characters.
    await bot.sendInlineKeyboard(42, 'Question', [[{ text: 'Publish', data: 'a'.repeat(64) }]]);
    strictEqual(JSON.stringify((requests[0]!.body.reply_markup)), JSON.stringify({ inline_keyboard: [[{ text: 'Publish', callback_data: 'a'.repeat(64) }]] }), 'expected the valid token unchanged');
    for (const data of ['', 'a'.repeat(65), '한'.repeat(22)]) {
      await rejects(() => bot.sendInlineKeyboard(42, 'Question', [[{ text: 'Publish', data }]]), /callback data/, 'expected invalid token to be refused');
      await rejects(() => bot.editMessageWithKeyboard(42, 7, 'Question', [[{ text: 'Publish', data }]]), /callback data/, 'expected invalid edited token to be refused');
    }
    strictEqual(requests.length, 1, 'expected no network call for invalid action tokens');
    ctx.recorder.event('telegram.button-validation', { checked: true });
    return { ok: true };
  },
}];
