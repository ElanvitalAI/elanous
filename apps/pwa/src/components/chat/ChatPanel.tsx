'use client';

// Single-screen chat panel shared by the standalone page and compact shell.

import { useIsBareWebChat } from '@/lib/use-bare-webchat';
import { useEffect, useRef, useState } from 'react';
import { ChatLayout } from './ChatLayout';
import { ReplayTabHost } from '@/components/views/ReplayTabHost';
import { ChatConversationList } from './ChatConversationList';
import { Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useCompactMode } from '@/lib/compact-mode';
import { useShellActivity } from '@/components/shell/use-shell-activity';
import { userIntentLogger } from '@/lib/user-intent-logger';
import { loadDesktopSides, saveDesktopSides } from '@/lib/desktop-sides';
import { useWords } from '@/lib/screen-words';

export interface ChatPanelProps {
  /** Only the standalone /chat page shows its conversation navigation. */
  showConversationList?: boolean;
  /** /chat uses the phone-density header in compact mode. */
  mobileSimple?: boolean;
}

export function ChatPanel(props: ChatPanelProps = {}) {
  // bare 핸들 호스트: /v1/sessions/store 를 릴레이가 안 넘긴다 — 죽은 «아직 대화가 없습니다» 목록·폴링을 숨긴다.
  const bareWebChat = useIsBareWebChat();
  const showConversationList = !!props.showConversationList && !bareWebChat;
  useEffect(() => {
    if (!props.showConversationList) return;
    void userIntentLogger.emit({
      surface: 'pwa',
      intent: { layer: 'navigation', kind: 'pwa.navigation.chat_opened', target: { kind: 'route', id: '/chat' } },
      surface_state: { route: '/chat' },
    });
  }, [props.showConversationList]);
  const { compact } = useCompactMode();
  const mobileSimple = !!props.mobileSimple && compact;
  const mobileActivity = useShellActivity();
  const sessionId = useDaemon().sessionId;
  const [conversationKey, setConversationKey] = useState(sessionId || 'default');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const t = useWords();
  // The same memory as the Chat · Terminal page: a list hidden there stays hidden here. null = not read yet, and then the
  // list is not drawn — a screen shown to guests must not flash the titles of past conversations.
  const [listShown, setListShown] = useState<boolean | null>(null);
  useEffect(() => { setListShown(loadDesktopSides(window.localStorage, 'chat').left); }, []);
  const showList = (left: boolean): void => {
    saveDesktopSides(window.localStorage, 'chat', { ...loadDesktopSides(window.localStorage, 'chat'), left });
    setListShown(left);
  };
  useEffect(() => {
    if (!drawerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [drawerOpen]);
  const adoptedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (adoptedSessionRef.current === sessionId) {
      adoptedSessionRef.current = null;
      return;
    }
    adoptedSessionRef.current = null;
    setConversationKey(sessionId || 'default');
  }, [sessionId]);

  const conversationButton = (
    <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Chats" aria-expanded={drawerOpen} aria-controls="chat-conversation-drawer" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-muted">
      <Menu className="h-4 w-4" aria-hidden="true" />
    </button>
  );
  const chat = (
    <ReplayTabHost key={conversationKey}>
    <ChatLayout
      // Only a selected session remounts; daemon adoption keeps the live turn.
      onSessionAdopt={(issued) => { adoptedSessionRef.current = issued; }}
      {...(showConversationList && compact && !mobileSimple ? { leading: conversationButton } : {})}
      {...(mobileSimple ? { mobileSimple, mobileActivity, ...(bareWebChat ? {} : { conversationButton }) } : {})}
    />
    </ReplayTabHost>
  );
  if (!showConversationList) return chat;

  return (
    <div className="flex h-full min-h-0 min-w-0">
      {listShown ? (
        <aside className={compact ? 'hidden' : 'hidden h-full w-[260px] shrink-0 flex-col border-r border-border md:flex'}>
          <div className="min-h-0 flex-1"><ChatConversationList /></div>
          <button type="button" onClick={() => showList(false)} aria-label={t('Hide the left side')} title={t('Hide the left side')}
            className="m-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><PanelLeftClose className="h-4 w-4" aria-hidden="true" /></button>
        </aside>
      ) : listShown === false && !compact && (
        <div className="hidden shrink-0 flex-col justify-end md:flex">
          <button type="button" onClick={() => showList(true)} aria-label={t('Show the left side')} title={t('Show the left side')}
            className="m-1 inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><PanelLeftOpen className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!compact && (
          <div className="shrink-0 border-b border-border bg-background px-3 py-2 md:hidden">
            <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Chats" aria-expanded={drawerOpen} aria-controls="chat-conversation-drawer" className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium hover:bg-muted">
              <Menu className="h-4 w-4" aria-hidden="true" /> Chats
            </button>
          </div>
        )}
        <div className="min-h-0 min-w-0 flex-1">{chat}</div>
      </div>
      {drawerOpen && (
        <div className={compact ? 'fixed inset-0 z-50' : 'fixed inset-0 z-50 md:hidden'}>
          <button type="button" aria-label="Close chats" onClick={() => setDrawerOpen(false)} className="absolute inset-0 bg-black/50" />
          <aside id="chat-conversation-drawer" role="dialog" aria-modal="true" aria-label="Chats" className="relative h-full w-[min(260px,85vw)] bg-background shadow-xl">
            <button type="button" aria-label="Close chats" onClick={() => setDrawerOpen(false)} className="absolute right-2 top-2 z-10 rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
            <ChatConversationList onSelect={() => setDrawerOpen(false)} />
          </aside>
        </div>
      )}
    </div>
  );
}
