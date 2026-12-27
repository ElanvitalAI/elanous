import { updateSessionMeta } from '../session/index.js';
import { debug } from '../debug/log.js';

/** Record the bot selected for a conversation on an accepted bot turn, without creating a missing session. */
export function bindBotConversation(sessionId: string, botId: string): void {
  try { updateSessionMeta(sessionId, meta => { meta.chatPersonaId = botId; }); }
  catch (error) { debug.log('bot.conversation', 'bind-failed', { sessionId, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
}
