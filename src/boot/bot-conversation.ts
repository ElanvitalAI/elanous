import { loadSession, updateSessionMeta, type SessionMeta } from '../session/index.js';
import { debug } from '../debug/log.js';

/** Before the bot of a conversation is written, keep the one it had: the messages without an owner were its conversation. */
export function keepOldHistoryBot(meta: SessionMeta): void {
  meta.oldHistoryBotId ??= meta.chatPersonaId ?? '';
}
/** The bot whose answers may be among the messages without an owner. */
export function oldHistoryBot(sessionId: string): string | undefined {
  const meta = loadSession(sessionId)?.meta;
  return (meta?.oldHistoryBotId ?? meta?.chatPersonaId) || undefined;
}

/** Record the bot selected for a conversation on an accepted bot turn, without creating a missing session. */
export function bindBotConversation(sessionId: string, botId: string): void {
  try { updateSessionMeta(sessionId, meta => { keepOldHistoryBot(meta); meta.chatPersonaId = botId; }); }
  catch (error) { debug.log('bot.conversation', 'bind-failed', { sessionId, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
}
