import { createHash } from 'node:crypto';
import { debug } from './debug/log.js';
import { buildTelegramTextInputSourceRef } from './input/input-source-kind.js';
import { defaultBaseUrl, defaultToken } from './telegram-dispatch-forward.js';
import type { TelegramMemberIdentity } from './telegram-member-scrap.js';

export interface TelegramMemberChatTurn {
  identity: TelegramMemberIdentity;
  memberId: string;
  text: string;
  signal: AbortSignal;
}

export interface TelegramMemberChatRelayDeps {
  baseUrl: () => string | null;
  token: () => string | null;
  fetchImpl: typeof fetch;
}

const unavailable = 'The Elanous daemon could not complete this chat turn. Please try again.';

export async function relayTelegramMemberChat(
  turn: TelegramMemberChatTurn,
  deps: TelegramMemberChatRelayDeps = { baseUrl: defaultBaseUrl, token: defaultToken, fetchImpl: fetch },
): Promise<string> {
  try {
    const url = deps.baseUrl();
    const token = deps.token();
    if (!url || !token) {
      debug.log('telegram.member-chat', 'daemon-unavailable');
      return unavailable;
    }
    const { identity, memberId, text, signal } = turn;
    const scope = createHash('sha256').update(JSON.stringify([memberId, identity.botId, identity.chatId])).digest('hex');
    const response = await deps.fetchImpl(new URL('/v1/prompt', url), {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: `telegram-member-${scope}`,
        userText: text,
        source: buildTelegramTextInputSourceRef({ relay: 'daemon-bridge' }),
      }),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      debug.log('telegram.member-chat', 'turn-refused', { status: response.status });
      return unavailable;
    }
    const result = await response.json() as { text?: unknown };
    debug.log('telegram.member-chat', 'turn-complete', { answered: typeof result.text === 'string' && !!result.text });
    return typeof result.text === 'string' && result.text ? result.text : unavailable;
  } catch {
    debug.log('telegram.member-chat', 'turn-failed', { cancelled: turn.signal.aborted });
    return unavailable;
  }
}
