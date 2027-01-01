'use client';

// Single-screen chat panel shared by the standalone page and compact shell.

import { useIsBareWebChat } from '@/lib/use-bare-webchat';
import { useEffect, useRef, useState } from 'react';
import { ChatLayout, type ChatQuestion } from './ChatLayout';
import { DeployConfirmCard } from './DeployConfirmCard';
import { ToolApprovalSheet } from '@/components/tool-approval/ToolApprovalSheet';
import { ReplayTabHost } from '@/components/views/ReplayTabHost';
import { ChatConversationList } from './ChatConversationList';
import { PhoneChatTitle, usePhoneNewChat } from './PhoneChatTitle';
import { Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useCompactMode } from '@/lib/compact-mode';
import { useShellActivity } from '@/components/shell/use-shell-activity';
import { userIntentLogger } from '@/lib/user-intent-logger';
import { loadDesktopSides, saveDesktopSides } from '@/lib/desktop-sides';
import { PhoneDebateLook, PhoneLook, phoneWidthNow, usePhoneWidth } from '@/lib/phone-look';
import { chatStarts, lastChat, READS_ON } from '@/lib/chat-start';
import { noteChatLeft, opensWithList, wasAway } from '@/lib/chat-first-view';
import { NEW_CHAT_EVENT } from '@/lib/desktop-space';
import { useWords } from '@/lib/screen-words';
import { useLookingAt } from '@/lib/notices';
import { ListCovers } from '@/lib/use-read-place';

export interface ChatPanelProps {
  /** Only the standalone /chat page shows its conversation navigation. */
  showConversationList?: boolean;
  /** /chat uses the phone-density header in compact mode. */
  mobileSimple?: boolean;
}

const SEEN_MS = 1_000; // not-policy: shorter than anybody looks at a screen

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
  const phoneLook = usePhoneWidth() && mobileSimple;
  const mobileActivity = useShellActivity();
  const newChat = usePhoneNewChat(!!props.mobileSimple);
  const daemon = useDaemon(), sessionId = daemon.sessionId;
  const spot = useRef<HTMLSpanElement>(null);
  useLookingAt(sessionId ? `chat:${sessionId}` : null, spot);
  const [conversationKey, setConversationKey] = useState(sessionId || 'default');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const now = useRef({ daemon, newChat, phone: false, inList: false }); now.current = { daemon, newChat, phone: mobileSimple, inList: phoneLook && drawerOpen };
  // Pressed open from a chat, the list has a way back to it; the app that starts with the list has no chat behind it.
  const [fromChat, setFromChat] = useState(false);
  // The list lies over the chat: a question that comes meanwhile stands at the foot of the list too, or it would run out unseen.
  const [waiting, setWaiting] = useState<ChatQuestion | null>(null);
  const question = waiting && ('tool' in waiting ? <ToolApprovalSheet {...waiting.tool} /> : <DeployConfirmCard {...waiting.deploy} />);
  // Below 641 px the list is a page of its own over the chat; a phone unfolded or on its side shows both side by side.
  const listPage = phoneLook && showConversationList;
  const twoPanes = mobileSimple && showConversationList && !phoneLook;
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!props.mobileSimple || !props.showConversationList) return;
    if (phoneWidthNow() && opensWithList(window.location?.search ?? '', window.localStorage, chatStarts())) setDrawerOpen(true);
    const drawnAt = Date.now();
    const note = (): void => noteChatLeft(window.localStorage, now.current.inList);
    // Who was in the list stays there. A question that waits, or words in the box, are not taken from the person's sight.
    const stays = (): boolean => !now.current.phone || now.current.inList
      || !!page.current?.querySelector?.('[data-el="tool-approval.card"], [role="dialog"]') || !!document.querySelector?.('[role="dialog"], [role="alertdialog"]')
      || [...(page.current?.querySelectorAll?.('textarea') ?? [])].some((box) => box.value.trim());
    // CHATS-LAST-CHAT-OPENS: back after a while is the same as opened from the start, whether the phone kept the app alive or not.
    const turned = (): void => {
      if (document.visibilityState !== 'visible') { note(); return; }
      if (!wasAway(window.localStorage) || stays()) return;
      const was = now.current.daemon.sessionId;
      void lastChat((path) => now.current.daemon.client.fetchResponse(path), READS_ON).then((last) => {
        if (last === undefined || last === was || now.current.daemon.sessionId !== was || stays()) return;
        if (last) now.current.daemon.setSessionId(last);
        else if (page.current?.querySelector?.('[data-elanous-said]')) now.current.newChat();
      });
    };
    const close = (): void => setDrawerOpen(false);
    document.addEventListener('visibilitychange', turned);
    window.addEventListener(NEW_CHAT_EVENT, close);
    return () => {
      // While a page opens, this panel is drawn twice within a moment. The first one was never seen, and nobody left it.
      if (Date.now() - drawnAt > SEEN_MS) note();
      document.removeEventListener('visibilitychange', turned);
      window.removeEventListener(NEW_CHAT_EVENT, close);
    };
  }, [props.mobileSimple, props.showConversationList]);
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
    setConversationKey((before) => {
      const now = sessionId || 'default';
      if (before !== 'default' && before !== now) setDrawerOpen(false);
      return now;
    });
  }, [sessionId]);

  const conversationButton = (
    <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Chats" aria-expanded={drawerOpen} aria-controls="chat-conversation-drawer" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-muted">
      <Menu className="h-4 w-4" aria-hidden="true" />
    </button>
  );
  const chat = (
    <PhoneLook value={phoneLook}>
    <PhoneDebateLook value={mobileSimple}>
    <ListCovers.Provider value={listPage && drawerOpen}>
    <span ref={spot} aria-hidden="true" className="absolute" />
    <ReplayTabHost key={conversationKey}>
    <ChatLayout
      // Only a selected session remounts; daemon adoption keeps the live turn.
      onSessionAdopt={(issued) => { adoptedSessionRef.current = issued; }}
      onQuestion={setWaiting}
      {...(showConversationList && compact && !mobileSimple ? { leading: conversationButton } : {})}
      {...(mobileSimple ? { mobileSimple, mobileActivity, ...(bareWebChat ? {} : { conversationButton: <PhoneChatTitle open={listPage && drawerOpen} {...(twoPanes ? {} : { onOpen: () => { setFromChat(true); setDrawerOpen(true); } })} onNew={newChat} /> }) } : {})}
    />
    </ReplayTabHost>
    </ListCovers.Provider>
    </PhoneDebateLook>
    </PhoneLook>
  );
  if (!showConversationList) return chat;

  return (
    <div ref={page} data-phone-chat={mobileSimple ? '' : undefined} className="relative flex h-full min-h-0 min-w-0">
      {twoPanes ? (
        <aside data-elanous-list-beside className="flex h-full w-[280px] shrink-0 flex-col border-r border-border"><ChatConversationList waits={waiting !== null} /></aside>
      ) : listShown ? (
        <aside className={compact ? 'hidden' : 'hidden h-full w-[260px] shrink-0 flex-col border-r border-border md:flex'}>
          <div className="min-h-0 flex-1"><ChatConversationList waits={waiting !== null} /></div>
          <button type="button" onClick={() => showList(false)} aria-label={t('Hide the left side')} title={t('Hide the left side')}
            className="m-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><PanelLeftClose className="h-4 w-4" aria-hidden="true" /></button>
        </aside>
      ) : listShown === false && !compact && (
        <div className="hidden shrink-0 flex-col justify-end md:flex">
          <button type="button" onClick={() => showList(true)} aria-label={t('Show the left side')} title={t('Show the left side')}
            className="m-1 inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><PanelLeftOpen className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      )}
      <div inert={listPage && drawerOpen} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!compact && (
          <div className="shrink-0 border-b border-border bg-background px-3 py-2 md:hidden">
            <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Chats" aria-expanded={drawerOpen} aria-controls="chat-conversation-drawer" className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium hover:bg-muted">
              <Menu className="h-4 w-4" aria-hidden="true" /> Chats
            </button>
          </div>
        )}
        <div className="min-h-0 min-w-0 flex-1">{chat}</div>
      </div>
      {listPage && drawerOpen && (
        <aside id="chat-conversation-drawer" data-elanous-list-page aria-label={t('Chat list')} className="absolute inset-0 z-30 bg-background">
          <ChatConversationList onSelect={() => setDrawerOpen(false)} waits={waiting !== null} question={question} page={fromChat ? { onBack: () => setDrawerOpen(false) } : {}} />
        </aside>
      )}
      {!mobileSimple && drawerOpen && (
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
