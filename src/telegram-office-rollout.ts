import type { TelegramBot, TgIncoming } from './telegram';
import { chatCardLabel, type ChatCard } from './domains/chat-card';
import { dispatchRolloutCallback, rolloutTelegramCard, type OfficeRolloutEntry, type RolloutSummary } from './domains/office-rollout-card';

/** Attach only after resolving the requester's user/org rollout entry. No global plan lookup. */
export function attachTelegramOfficeRollout(
  bot: Pick<TelegramBot, 'isOwnerAllowed' | 'sendInlineKeyboard' | 'onCallbackQuery' | 'answerCallbackQuery'>,
  owner: Pick<TgIncoming, 'chatId' | 'userId' | 'threadId'>,
  entry: OfficeRolloutEntry,
) {
  const messages = new Map<string, number>();
  const detach = bot.onCallbackQuery(async q => {
    if (!q.data.startsWith('rollout:')) return;
    const id = q.data.split(':')[2]!;
    const expectedMessageId = messages.get(id);
    if (!bot.isOwnerAllowed(q.userId) || q.userId !== owner.userId || q.chatId !== owner.chatId
      || q.threadId !== owner.threadId || expectedMessageId === undefined || q.messageId !== expectedMessageId) return;
    try {
      const result = await dispatchRolloutCallback(entry, q.data);
      await bot.answerCallbackQuery(q.id, { text: `${chatCardLabel(`rollout.${result.state}`)}${result.runId ? `: ${result.runId}` : ''}` });
    } catch { await bot.answerCallbackQuery(q.id, { text: chatCardLabel('rollout.failed') }); }
  });
  return {
    detach,
    async present(card: ChatCard<RolloutSummary>) {
      if (!bot.isOwnerAllowed(owner.userId)) throw new Error('Rollout requires an authorized admin');
      const view = rolloutTelegramCard(card);
      const sent = await bot.sendInlineKeyboard(owner.chatId, view.text, view.buttons, { threadId: owner.threadId });
      if (sent) messages.set(card.data.plan, sent.messageId);
    },
  };
}
