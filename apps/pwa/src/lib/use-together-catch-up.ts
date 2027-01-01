import { useEffect } from 'react';
import type { ChatMessage } from './chat-message-types';
import { restorableChatMessages } from './session-restore';
import { catchUpTogether } from './together-catch-up';

/** Read the current stored run on foreground return, not a replay of missed events. */
export function useTogetherCatchUp(sessionId: string | null, restoredSession: string | null, client: { fetchJson<T>(path: string): Promise<T> }, config: { baseUrl: string; token?: string }, currentSession: { current: string | null }, setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>) {
  useEffect(() => {
    if (!sessionId || restoredSession !== sessionId || typeof document === 'undefined') return;
    let alive = true;
    let sequence = 0;
    const visible = () => {
      const request = ++sequence;
      if (document.visibilityState !== 'visible') return;
      void client.fetchJson<{ messages?: Array<{ role: string; content: string }> }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`)
        .then(result => {
          if (!alive || request !== sequence || currentSession.current !== sessionId) return;
          const stored = restorableChatMessages(result.messages ?? [], Date.now(), config);
          setMessages(previous => catchUpTogether(previous, stored));
        }).catch(() => { /* Keep the current card; a later return can retry. */ });
    };
    document.addEventListener('visibilitychange', visible);
    return () => { alive = false; document.removeEventListener('visibilitychange', visible); };
  }, [sessionId, restoredSession, client, config, currentSession, setMessages]);
}
