'use client';
// HQ-OUTSIDE-SCREENS — while a page is locked at the outside door, the line of news is cut. Opened again, the chat listens anew and reads what was said
// meanwhile, each message once. An answer that is still being written elsewhere has no beginning for this page: it is looked for until it stands in the store.
import { type Dispatch, type SetStateAction, useEffect, useRef, useSyncExternalStore } from 'react';
import { catchUpMessages } from './acp-reopen';
import { namesFor } from './bot-called';
import type { ChatMessage } from './chat-message-types';
import type { DaemonClient } from './daemon-client';
import { outsideLock } from './outside-lock';
import { restorableChatMessages } from './session-restore';

const AGAIN_MS = 5000, LOOKS = 120; // not-policy: ten minutes, the time of a long answer
export function useChatAfterLock(chat: {
  readonly sessionId: string | null; readonly client: DaemonClient; readonly config: Parameters<typeof restorableChatMessages>[2];
  /** The bubble of an answer that was being written elsewhere. */ readonly cut: { current: string | null };
  /** This page's own answer is running. */ readonly busy: { readonly current: boolean };
  readonly setMessages: Dispatch<SetStateAction<ChatMessage[]>>; readonly gone: string;
}): number {
  const opened = useSyncExternalStore(outsideLock.subscribe, outsideLock.opened, () => 0), done = useRef(opened), now = useRef(chat); now.current = chat;
  const { sessionId, client } = chat;
  useEffect(() => {
    if (done.current === opened) return;
    done.current = opened;
    if (!sessionId) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const { cut, setMessages, gone } = now.current, lost = cut.current; cut.current = null;
    const look = async (left: number): Promise<void> => {
      const read = await client.fetchJson<{ messages?: { role: string; content: string; botTurnOwner?: string }[] }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`).catch(() => null);
      const byId = await namesFor(client, read?.messages ?? []), at = Date.now();
      if (!alive) return;
      const stored = restorableChatMessages(read?.messages ?? [], at, now.current.config, { byId, gone }).map((one) => ({ ...one, id: `back-${at}-${one.id}` }));
      if (stored.length) setMessages((shown) => catchUpMessages(shown.filter((one) => one.id !== lost), stored, null, now.current.busy.current));
      if (left > 0 && !now.current.busy.current && (!read || stored.at(-1)?.role === 'user')) timer = setTimeout(() => void look(left - 1), AGAIN_MS); // wait-reason: the answer is written elsewhere and nobody tells this page its beginning
    };
    void look(LOOKS);
    return () => { alive = false; clearTimeout(timer); };
  }, [opened, sessionId, client]);
  return opened;
}
