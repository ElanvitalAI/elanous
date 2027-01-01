import type { LLMMessage } from '../llm.js';
import { oldHistoryBot } from './bot-conversation.js';
import type { DaemonHistoryMessages } from './daemon-runtime-contract.js';

/**
 * One conversation, several voices. What the person writes and what plain Elanous answers is the ordinary talk of the conversation:
 * whoever is called next reads it («@bot make a table of this»). What a bot answers may hold its private notes, so only that bot reads
 * it again; everybody else reads that a bot answered there. A person who wants another bot to know it writes or quotes it.
 */
type OwnedMessage = LLMMessage & { botTurnOwner?: string };
/** The owner of ordinary talk, written only where a missing owner could mean «the bot of an older conversation». */
const ORDINARY = '';
export const OTHER_BOT_ANSWERED = '[Another bot answered here. Its answer is not shown to you.]';

export function botTurnHistory(history: DaemonHistoryMessages, botId: string | undefined, oldBotOf: (sessionId: string) => string | undefined = oldHistoryBot): DaemonHistoryMessages {
  return {
    get(sessionId) {
      const messages = history.get(sessionId) as OwnedMessage[];
      const old = botId !== undefined && messages.some(message => message.botTurnOwner === undefined) ? oldBotOf(sessionId) : undefined;
      const readable = (message: OwnedMessage) => message.botTurnOwner === undefined
        ? message.role === 'user' || old === undefined || old === botId
        : message.botTurnOwner === ORDINARY || message.botTurnOwner === botId;
      const shown: LLMMessage[] = [];
      let told = false;
      for (const message of messages) {
        if (readable(message)) {
          const { botTurnOwner: _owner, ...plain } = message;
          shown.push(plain); told = false;
        } else if (!told && message.role === 'assistant') {
          shown.push({ role: 'assistant', content: OTHER_BOT_ANSWERED }); told = true;
        }
      }
      return shown;
    },
    append(sessionId, messages) {
      // The person's own line comes alone; what a turn made has an answer in it.
      const said = messages.every(message => message.role === 'user');
      const owner = said ? undefined : botId ?? (oldBotOf(sessionId) === undefined ? undefined : ORDINARY);
      history.append(sessionId, messages.map(({ botTurnOwner: _owner, ...message }: OwnedMessage) => owner === undefined ? message : { ...message, botTurnOwner: owner }));
    },
  };
}
