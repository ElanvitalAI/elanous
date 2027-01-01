import type { DaemonClient } from './daemon-client';

export interface ChatPersona {
  personaId: string;
  displayName: string;
  avatarUrl?: string;
  brandColor?: string;
}

const key = (sessionId: string): string => `elanous:chat:persona:${sessionId}`;

export function selectChatPersona(sessionId: string, personaId: string, storage: Pick<Storage, 'setItem'>): void {
  storage.setItem(key(sessionId), personaId);
}

export function selectedChatPersona(sessionId: string, storage: Pick<Storage, 'getItem'>): string | undefined {
  return storage.getItem(key(sessionId)) || undefined;
}

export async function handleChatPersona(
  args: readonly string[], sessionId: string, client: Pick<DaemonClient, 'fetchJson'>,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): Promise<string> {
  if (args.length === 1 && args[0] === '-') {
    storage.removeItem(key(sessionId));
    return '이 대화의 페르소나를 뺐습니다';
  }
  if (args.length > 1 && args[0] === '-') return '쓰는 법: /persona [이름|-]';
  try {
    if (args.length === 0) {
      const response = await client.fetchJson<{ personas: ChatPersona[] }>('/v1/personas');
      if (!Array.isArray(response.personas)) return '페르소나 목록을 읽지 못했습니다';
      const selected = selectedChatPersona(sessionId, storage);
      return `페르소나: ${response.personas.map((p) => `${p.displayName} (${p.personaId})${p.personaId === selected ? ' (지금)' : ''}`).join(' · ') || '없음'}\n고르기: /persona <이름> · 빼기: /persona -`;
    }
    const name = args.join(' ');
    const resolved = await client.fetchJson<{ persona: ChatPersona }>(`/v1/personas/${encodeURIComponent(name)}`);
    if (!resolved.persona?.personaId) return `그런 페르소나가 없습니다: ${name}`;
    selectChatPersona(sessionId, resolved.persona.personaId, storage);
    return `${resolved.persona.displayName} 페르소나를 이 대화에 골랐습니다`;
  } catch (error) {
    if (args.length > 0 && error instanceof Error && error.message.includes('404')) {
      return `그런 페르소나가 없습니다: ${args.join(' ')}`;
    }
    return '페르소나 목록을 읽지 못했습니다';
  }
}

const memorylessKey = (sessionId: string): string => `elanous:chat:persona-memoryless:${sessionId}`;

/** CHAT-PICKS-A-BOT «기억 없이» — per-conversation switch. While on, the chosen
 *  bot's notes are neither loaded into the prompt nor written for it. */
export function chatPersonaMemoryless(sessionId: string, storage: Pick<Storage, 'getItem'>): boolean {
  return storage.getItem(memorylessKey(sessionId)) === '1';
}

export function setChatPersonaMemoryless(
  sessionId: string, on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'>,
): void {
  if (on) storage.setItem(memorylessKey(sessionId), '1');
  else storage.removeItem(memorylessKey(sessionId));
}

/** The service gives a new conversation its own id: the bot picked for it (and «without memory») goes along to that id. */
export function takeBotAlong(from: string, to: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): void {
  for (const named of [key, memorylessKey]) {
    const kept = storage.getItem(named(from));
    if (kept === null) continue;
    storage.setItem(named(to), kept);
    storage.removeItem(named(from));
  }
}

/** CHAT-PICKS-A-BOT C4 «엘라누스에게 묻기» — drop the chosen bot for this
 *  conversation so the next turn goes to Elanous itself. */
export function clearChatPersona(sessionId: string, storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(key(sessionId));
}

/** The «기억 없이» chat command (:기억없이 / :memoryless). */
export function handleChatMemoryless(
  args: readonly string[], sessionId: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): string {
  const on = chatPersonaMemoryless(sessionId, storage);
  const wanted = args[0]?.trim();
  if (wanted === undefined || wanted === '') {
    return on
      ? '이 대화는 «기억 없이»입니다 — 고른 봇의 수첩을 읽지도 쓰지도 않습니다. 끄기: /기억없이 끔'
      : '이 대화는 봇의 기억을 씁니다. 켜기: /기억없이 켬';
  }
  if (wanted === '켬' || wanted === 'on' || wanted === '1' || wanted === 'true') {
    setChatPersonaMemoryless(sessionId, true, storage);
    return '이 대화를 «기억 없이»로 바꿨습니다 — 고른 봇의 수첩을 읽지도 쓰지도 않습니다';
  }
  if (wanted === '끔' || wanted === 'off' || wanted === '0' || wanted === 'false' || wanted === '-') {
    setChatPersonaMemoryless(sessionId, false, storage);
    return '이 대화가 다시 봇의 기억을 씁니다';
  }
  return '쓰는 법: /기억없이 [켬|끔]';
}

/** CHAT-PICKS-A-BOT C4 — the daemon reports the chosen bot cannot be called
 *  («Selected bot not found: …» / «Bot memory is unreadable»). Extract the
 *  reason for the «이 봇을 부르지 못했습니다» + «엘라누스에게 묻기» surface;
 *  null when the failure is not about the bot. */
export function chatBotUnavailableReason(error: unknown): string | null {
  const text = error instanceof Error ? error.message : String(error);
  const notFound = /^Selected bot not found: (.+)$/.exec(text);
  if (notFound) return `고른 봇(${notFound[1]})을 찾지 못했습니다`;
  if (text === 'Bot memory is unreadable') return '봇의 수첩을 읽지 못했습니다';
  return null;
}
