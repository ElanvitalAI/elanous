'use client';

// CHATS-READ-PLACE-FOLLOWS — a chat opens where the person stopped reading, on whichever device that was, or at the first message they have not seen.
// The place is set once, before the chat is painted; from then on only the person moves it. Each chat has its own.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { draftPath } from '../../../../src/maturity/draft-follows';
import { findSaid, opensAt, saidMark, seenFurther, type OpensAt, type ReadPlace, type Said } from '../../../../src/maturity/read-place';
import { distanceFromBottom, findScrollViewport, isNearBottom, isScrollIntentKey, USER_SCROLL_INTENT_EVENTS, type StickState } from './chat-autoscroll';
import { loadSnapshot, saveSnapshot, snapshotKey } from './snapshot';

const PAUSE_MS = 1_500; // not-policy: a pause while reading, not a wait anybody sees
const SETTLE_MS = 3_000; // not-policy: pictures and fonts above the place arrive in this time; the words stay where they are meanwhile
const BACK_MS = 10_000; // not-policy: how long a chat that is opened again may take to read what it missed
const ROOM_PX = 36; // not-policy: the quiet mark stands above the first new message

/** The list of chats lies over the chat (a phone): nobody looks at the chat under it. */
export const ListCovers = createContext(false);

type Ask = (path: string, init?: RequestInit) => Promise<Response>;
interface OwnPlace { readonly place: ReadPlace; /** The chat's computer has it too. */ readonly sent: boolean }
export interface Reading { readonly ready: boolean; readonly place: ReadPlace | null; readonly keep: (place: ReadPlace, leaving: boolean) => void }

/** The page's side of the record: `there` = what came with the messages. What this device could not send yet is newer. */
export function useReading(chat: string, ready: boolean, there: ReadPlace | null, ask: Ask): Reading {
  const asks = useRef(ask); asks.current = ask;
  return useMemo(() => {
    const key = snapshotKey('chatScroll', `chat.${chat}`), own = loadSnapshot<OwnPlace>(key);
    return {
      ready, place: own && (!own.sent || !there) ? own.place : there,
      keep: (place, leaving) => {
        if (!chat) return;
        saveSnapshot(key, { place, sent: false });
        const words = JSON.stringify(place);
        void Promise.resolve().then(() => asks.current(draftPath(chat), { method: 'PUT', keepalive: leaving, headers: { 'content-type': 'application/json' }, body: `{"place":${words}}` }))
          .then((answer) => { if (answer.ok && JSON.stringify(loadSnapshot<OwnPlace>(key)?.place) === words) saveSnapshot(key, { place, sent: true }); })
          .catch(() => undefined); // it stays on this device and goes with the next one
      },
    };
  }, [chat, ready, there]);
}

export interface SaidMessage extends Said { readonly id: string; readonly streaming?: boolean }
/** What counts as said: not a step without words, and not an answer that is still being written. */
export const saidOf = <T extends SaidMessage>(messages: readonly T[]): T[] => messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.streaming && !!m.text.trim());

/** Moves the list once and keeps the record. Returns the number of the first new message, which gets the mark. */
export function useReadPlace({ reading, messages, pending, frame, stick, moved }: {
  reading: Reading | undefined;
  pending: boolean;
  messages: readonly SaidMessage[];
  frame: RefObject<HTMLElement | null>;
  stick: RefObject<StickState>;
  /** The list was put at its place: what follows is no message that the person sent just now. */
  moved: () => void;
}): number | null {
  const [firstNew, setFirstNew] = useState<number | null>(null), [turn, setTurn] = useState(0);
  const said = useRef(messages); said.current = saidOf(messages);
  const own = useRef({ placed: false, touched: false, back: false, hold: null as OpensAt | null, seen: null as ReadPlace | null, kept: '', count: 0, pending: false, covered: false }).current;
  const covered = useContext(ListCovers);
  // Between two chats the page shows, for a moment, the next chat's name over this one's messages: its record is not ready then and gets nothing.
  const record = useRef<Reading | undefined>(undefined); if (reading?.ready) record.current = reading;

  const rows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-elanous-said]')].map((row) => ({ n: Number(row.dataset.elanousSaid), box: row.getBoundingClientRect() })).filter(({ box }) => box.height > 0);
  const put = (root: HTMLElement, to: OpensAt): void => {
    const row = to.kind === 'end' ? undefined : rows(root).find(({ n }) => n >= to.n), top = root.getBoundingClientRect().top;
    root.scrollTop = !row || to.kind === 'end' ? root.scrollHeight : root.scrollTop + row.box.top - top + (to.kind === 'at' ? to.into * row.box.height : -ROOM_PX);
    stick.current = { stuck: distanceFromBottom(root) < 4 };
  };
  /** Nothing is seen while the page is hidden, but the moment it goes away still counts (`leaving`). */
  const look = (leaving: boolean): ReadPlace | null => {
    const root = findScrollViewport(frame.current), all = said.current;
    if (!own.placed || !root || !root.clientHeight || !all.length || (!leaving && globalThis.document?.visibilityState === 'hidden')) return own.seen;
    const view = root.getBoundingClientRect(), at = rows(root), end = isNearBottom(root);
    const seen = end ? all.length - 1 : at.filter(({ box }) => box.top < view.bottom - ROOM_PX).at(-1)?.n, first = at.find(({ box }) => box.bottom > view.top + 1);
    if (seen === undefined || !all[seen] || !first || !all[first.n]) return own.seen;
    // After «restart from here» the chat is shorter than what was seen of it: it counts anew.
    own.seen = seenFurther(own.seen && own.seen.last.n < all.length ? own.seen : null, { last: saidMark(all, seen), at: end ? null : { ...saidMark(all, first.n), into: Math.min(1, Math.max(0, (view.top - first.box.top) / first.box.height)) } });
    return own.seen;
  };
  const keep = (leaving: boolean): void => {
    const place = look(leaving), words = JSON.stringify(place);
    if (!place || words === own.kept || !record.current) return;
    own.kept = words;
    record.current.keep(place, leaving);
  };

  /** Out of sight: written down also when nothing moved, because the time of it says which chat was the last. */
  const write = (): void => { own.kept = ''; keep(true); };
  /** A chat under the list was not looked at now. Its last look ended when the list came. */
  const left = (): void => { if (!own.covered) write(); };

  const ready = reading?.ready ?? false, some = messages.length > 0, count = said.current.length;
  // Before the place is set: a chat that opens under the list writes nothing. While the next chat opens, this one stays as covered as it was.
  useLayoutEffect(() => {
    if (!ready || own.covered === covered) return;
    own.covered = covered;
    if (own.placed) write();
  }, [ready, covered]);
  useLayoutEffect(() => {
    const root = findScrollViewport(frame.current);
    if (!reading || !ready) return;
    // What the person sends goes where it always went, to the end; it is not news.
    if (pending && !own.pending) { own.hold = null; own.back = false; }
    if (count > own.count && !own.back) own.hold = null;
    own.pending = pending; own.count = count;
    if (!own.placed) {
      if (some && !root) return;
      own.placed = true; own.seen = reading.place; // nothing is `kept` yet: each opening writes the place once, which is how the last chat is known
      if (!root || own.touched) return;
      const to = opensAt(said.current, reading.place);
      own.hold = to.kind === 'end' ? null : to;
      put(root, to); moved(); look(false); // what stands there on opening is seen, also when the person moves up at once
      if (to.kind === 'new') setFirstNew(to.n);
    } else if (own.back && root && own.seen && !messages.some((m) => m.streaming)) {
      const next = findSaid(said.current, own.seen.last) + 1;
      if (next < said.current.length) { own.back = false; own.hold = { kind: 'new', n: next }; put(root, own.hold); moved(); setFirstNew(next); }
    }
  }, [ready, some, messages, pending, turn]);
  // The mark itself takes a line: the place is set again before anything is painted.
  useLayoutEffect(() => { const root = findScrollViewport(frame.current); if (root && firstNew !== null && own.hold) put(root, own.hold); }, [firstNew]);

  useEffect(() => {
    const root = findScrollViewport(frame.current), around = frame.current;
    if (!ready || !root || !around) return;
    let pause: ReturnType<typeof setTimeout> | undefined;
    // wait-reason: the place is kept when the person rests, not at every step of the wheel
    const rest = (): void => { clearTimeout(pause); pause = setTimeout(() => { if (!own.covered) keep(false); }, PAUSE_MS); };
    // wait-reason: after this the list is the person's alone, also if something above still changes its height
    const settled = setTimeout(() => { own.hold = null; }, SETTLE_MS);
    const touch = (event: Event): void => { if (event.type !== 'keydown' || isScrollIntentKey((event as KeyboardEvent).key)) { own.touched = true; own.hold = null; own.back = false; } };
    const grows = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (own.hold) put(root, own.hold); });
    if (root.firstElementChild) grows?.observe(root.firstElementChild);
    root.addEventListener('scroll', rest, { passive: true });
    for (const type of USER_SCROLL_INTENT_EVENTS) around.addEventListener(type, touch, { passive: true });
    rest();
    return () => { clearTimeout(pause); clearTimeout(settled); grows?.disconnect(); root.removeEventListener('scroll', rest); for (const type of USER_SCROLL_INTENT_EVENTS) around.removeEventListener(type, touch); };
  }, [ready, some, count]);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.addEventListener) return;
    let seconds: ReturnType<typeof setTimeout> | undefined;
    const turned = (): void => {
      clearTimeout(seconds);
      if (document.visibilityState === 'hidden') { left(); return; }
      // An answer that came while the page was away is read from its first line. Who had scrolled up stays there.
      own.back = stick.current.stuck;
      // wait-reason: a page that comes back reads the chat once more; what arrives later is news under the reader's eyes
      seconds = setTimeout(() => { own.back = false; }, BACK_MS);
      setTurn((n) => n + 1);
    };
    document.addEventListener('visibilitychange', turned);
    return () => { clearTimeout(seconds); document.removeEventListener('visibilitychange', turned); };
  }, []);
  useLayoutEffect(() => left, []);
  return firstNew;
}
