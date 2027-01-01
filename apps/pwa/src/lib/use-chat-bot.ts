'use client';

import { useEffect, useState } from 'react';
import type { DaemonClient } from './daemon-client';
import { botAbout, botCallName } from './bot-called';
import { selectedChatPersona } from './chat-persona';
import { useKorean, useWords } from './screen-words';

/** The bot a conversation was begun for (from its own page, or picked for the whole conversation), by the name people call it. */
export function useChatBot(client: Pick<DaemonClient, 'fetchJson'>, sessionId: string | null): { name: string; about: string } | null {
  const t = useWords();
  const korean = useKorean();
  const [bot, setBot] = useState<{ of: string; displayName: string; description?: string } | null>(null);
  useEffect(() => {
    let id: string | undefined;
    try { id = sessionId ? selectedChatPersona(sessionId, localStorage) : undefined; } catch { /* no storage: Elanous */ }
    if (!id || !sessionId) return;
    let alive = true;
    void client.fetchJson<{ persona?: { displayName?: string; description?: string } }>(`/v1/personas/${encodeURIComponent(id)}`).then(({ persona }) => {
      if (alive && persona?.displayName) setBot({ of: sessionId, displayName: persona.displayName, ...(persona.description ? { description: persona.description } : {}) });
    }).catch(() => { /* the answer itself says whose it is */ });
    return () => { alive = false; };
  }, [client, sessionId]);
  return bot && bot.of === sessionId ? { name: botCallName(bot.displayName), about: botAbout(bot.description, korean, t) } : null;
}
