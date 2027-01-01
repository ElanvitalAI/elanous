'use client';

// PHONE-APP-B — the head line of the chat at phone width: the name of the conversation, and the other conversations behind it.
import { useEffect, useState } from 'react';
import { ChevronLeft, SquarePen } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { startNewChat } from '@/lib/new-chat';
import { useWords } from '@/lib/screen-words';
import { useSessions } from '@/lib/use-sessions';
import { chatName } from '@/lib/shared-name';
import { conversationTitle } from './conversation-list-labels';

/** The phone app presses its own «new chat» button and tells the page with this event. */
export const PHONE_NEW_CHAT_EVENT = 'elanous:phone-new-chat';

/** A new conversation, also asked for by the button of the phone app. Held by the panel and not by the head line: a wide pane has no head line. */
export function usePhoneNewChat(listens: boolean): () => void {
  const daemon = useDaemon();
  const start = (): void => { startNewChat(daemon.setSessionId); };
  useEffect(() => {
    if (!listens) return;
    window.addEventListener(PHONE_NEW_CHAT_EVENT, start);
    return () => window.removeEventListener(PHONE_NEW_CHAT_EVENT, start);
  });
  return start;
}

export function PhoneChatTitle({ open, onOpen, onNew }: { open: boolean; /** The door to the list; absent where the list stands beside the chat. */ onOpen?: () => void; onNew: () => void }) {
  const t = useWords();
  const daemon = useDaemon();
  const sessions = useSessions();
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [hasSystem, setHasSystem] = useState(false);
  const [begun, setBegun] = useState<Record<string, string | undefined>>({});
  useEffect(() => {
    let alive = true;
    void daemon.client.fetchJson<{ sessions?: { id: string; title: string; createdAt?: string }[]; system?: number }>('/v1/sessions/store').then((body) => {
      if (!alive) return;
      setTitles((current) => ({ ...current, ...Object.fromEntries((body.sessions ?? []).map((card) => [card.id, card.title])) }));
      setHasSystem((body.system ?? 0) > 0);
      setBegun(Object.fromEntries((body.sessions ?? []).map((card) => [card.id, card.createdAt])));
    }).catch(() => { /* the name of the first words stays */ });
    return () => { alive = false; };
  }, [daemon.client, sessions]);
  const session = sessions.find((one) => one.id === daemon.sessionId);
  // One of the computer's own records is not in the list; it is asked for by itself.
  const unlisted = !session && !titles[daemon.sessionId] && hasSystem ? daemon.sessionId : '';
  useEffect(() => {
    if (!unlisted) return;
    let alive = true;
    void daemon.client.fetchJson<{ sessions?: { id: string; title: string }[] }>(`/v1/sessions/store?id=${encodeURIComponent(unlisted)}`).then((body) => {
      const card = body.sessions?.[0];
      if (alive && card) setTitles((current) => ({ ...current, [card.id]: card.title }));
    }).catch(() => { /* it stays a new chat */ });
    return () => { alive = false; };
  }, [daemon.client, unlisted]);
  const own = session ? conversationTitle(session, titles[session.id]) : titles[daemon.sessionId] || t('New chat');
  const title = chatName(own, t, begun[daemon.sessionId]);
  return <>
    {onOpen && <button type="button" data-elanous-list-door onClick={onOpen} aria-expanded={open} aria-controls="chat-conversation-drawer" className="-ml-2 inline-flex min-h-11 shrink-0 items-center rounded-lg pr-2 text-base font-medium text-link hover:bg-muted">
      <ChevronLeft className="h-6 w-6" aria-hidden="true" />{t('Chat list')}
    </button>}
    <span data-elanous-chat-title className="flex min-h-11 min-w-0 items-center text-base font-semibold"><span className="truncate">{title}</span></span>
    <button type="button" data-elanous-web-only onClick={onNew} aria-label={t('New chat')} className="ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-muted">
      <SquarePen className="h-5 w-5" aria-hidden="true" />
    </button>
  </>;
}
