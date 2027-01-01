'use client';

// CHATS-DRAFT-FOLLOWS — this page's side: the box of the chat in sight and the draft that the chat's computer keeps for the person's other devices.
import { useEffect, useRef, useState } from 'react';
import { deviceName, draftFollower, draftPath, type DraftAnswer, type DraftNews, type SeenDraft } from '../../../../src/maturity/draft-follows';
import { loadSnapshot, saveSnapshot, snapshotKey } from './snapshot';
import { CHAT_DRAFT_SAVE_PAUSE_MS } from './chat-draft-follow';
type Ask = (path: string, init?: RequestInit) => Promise<Response>;

/** `read`: the box as it is now. `value` is the one of the last render: in the moment another chat opens it still holds the words of the chat before. */
export function useDraftFollows(chat: string, value: string, read: () => string, write: (text: string) => void, ask: Ask | null): { news: DraftNews; take: () => void; close: () => void; clear: () => void } {
  const [news, setNews] = useState<DraftNews>(null);
  const box = useRef(read), put = useRef(write), asks = useRef(ask), follower = useRef<ReturnType<typeof draftFollower> | null>(null);
  box.current = read; put.current = write; asks.current = ask;
  const on = ask !== null;
  useEffect(() => {
    setNews(null);
    if (!chat || !on || typeof document === 'undefined' || !document.addEventListener) return;
    const key = snapshotKey('chatInput', `seen.${chat}`), path = draftPath(chat);
    const one = draftFollower({
      device: deviceName(navigator),
      box: { read: () => box.current(), write: (text) => put.current(text) },
      seen: () => loadSnapshot<SeenDraft>(key),
      remember: (seen) => saveSnapshot(key, seen),
      say: setNews,
      ask: async (init) => {
        const answer = await asks.current!(path, init && { method: 'PUT', keepalive: init.leaving, headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) });
        return answer.ok ? await answer.json() as DraftAnswer : null;
      },
    });
    follower.current = one;
    void one.look();
    const seen = (): void => { if (document.visibilityState === 'hidden') void one.put(true); else void one.look(); };
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('focus', seen);
    return () => { document.removeEventListener('visibilitychange', seen); window.removeEventListener('focus', seen); one.end(); follower.current = null; };
  }, [chat, on]);
  useEffect(() => {
    // wait-reason: the words go to the chat's computer when the person pauses, not at every letter
    const pause = setTimeout(() => { void follower.current?.put(); }, CHAT_DRAFT_SAVE_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [chat, value]);
  return { news, take: () => follower.current?.take(), close: () => follower.current?.close(), clear: () => follower.current?.clear() };
}
