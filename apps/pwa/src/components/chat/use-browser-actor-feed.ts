'use client';

// VIEW-BROWSER-AGENT-TAB A4 — the browser widget's live follow of its session actor (lib/browser-actor-feed.ts): on mount it
// asks the desktop for the events after the last seq it drew, then draws each next seq once. Outside the desktop (a browser
// tab) nobody answers and the card stays the transcript's own.

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { debugLog } from '@/lib/debug';
import { BROWSER_ACTOR_FEED_EVENT, BrowserActorFeedClient, announcedSession, browserActorCallLine, followedSession, type BrowserActorFeedFrame, type BrowserActorView } from '@/lib/browser-actor-feed';

function seqStore(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

/** The widget's steps (tool-call ids · the session a finished result named): the widget follows the latest step's session —
 *  a running step learns it from the desktop's announcement for that very call (before a consent wait can block it). */
export function useBrowserActorFeed(steps: readonly { id: string; session?: string }[], enabled: boolean): BrowserActorView | null {
  const [announced, setAnnounced] = useState<ReadonlyMap<string, string>>(() => new Map());
  const callKey = steps.map((s) => s.id).join('\n');
  // The latest step has no session yet (it is running — maybe waiting on a consent dialog): ask the desktop by its call id.
  const last = steps.at(-1);
  const askCall = last && !last.session ? last.id : null;
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !callKey) return;
    const calls = callKey.split('\n');
    const on = (e: Event) => {
      const hit = announcedSession((e as CustomEvent<BrowserActorFeedFrame>).detail, calls);
      if (hit) setAnnounced((prev) => (prev.get(hit.call) === hit.session ? prev : new Map(prev).set(hit.call, hit.session)));
    };
    window.addEventListener(BROWSER_ACTOR_FEED_EVENT, on);
    // The lookup is the record (a mount after the desktop's announcement still finds it); an unknown call answers «not yet»
    // and the next announcement or the step's result names the session.
    if (askCall) console.log(browserActorCallLine(askCall));
    return () => window.removeEventListener(BROWSER_ACTOR_FEED_EVENT, on);
  }, [callKey, askCall, enabled]);
  const session = followedSession(steps, announced);
  const [view, setView] = useState<BrowserActorView | null>(null);
  useEffect(() => {
    if (!session || !enabled || typeof window === 'undefined') { setView(null); return; }
    const client = new BrowserActorFeedClient(session, seqStore(), (line) => console.log(line), (event, next) => {
      debugLog('desktop.browser-widget', { action: 'actor-event', seq: next.lastSeq, kind: event?.kind ?? next.kind });
      // One commit per event: a replayed consent wait or handoff is drawn in its turn, not folded into the last view.
      flushSync(() => setView(next));
    });
    setView(client.view);
    const on = (e: Event) => { client.receive((e as CustomEvent<BrowserActorFeedFrame>).detail); };
    window.addEventListener(BROWSER_ACTOR_FEED_EVENT, on);
    client.connect();
    return () => window.removeEventListener(BROWSER_ACTOR_FEED_EVENT, on);
  }, [session, enabled]);
  return view;
}
