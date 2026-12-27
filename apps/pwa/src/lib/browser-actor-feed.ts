import type { PageWaitProgress } from '../../../../src/browser-shared/page-wait-progress';
// VIEW-BROWSER-AGENT-TAB A4 — the chat browser widget follows the browser session actor by seq. The widget remembers one
// number per session (the last seq it drew); on mount — a new card, a reloaded page, a restarted app — it asks the desktop
// for the events after it (apps/desktop/src/browser-actor-feed-relay.ts) and draws each next seq exactly once. The actor's
// own event list is the one record: nothing else is kept here.
//
// 세 얼굴: 관측 = data-elanous-browser-actor (last kind) · data-elanous-browser-actor-seq on the widget / 판단 근거 = seq
//          (a seq at or below the last drawn is a repeat · a seq past the next is a gap) / 수복과 인계 = a gap asks again
//          from the last drawn seq · an ended or unknown session reads «Ended» once instead of an empty card.

export const BROWSER_ACTOR_FEED_EVENT = 'elanous:browser-actor';
const WIDGET_LINE = 'elanous-browser-widget ';
const SEQ_KEY = 'elanous.browser-actor.lastSeq.';

export type BrowserActorKind = 'step' | 'cursor' | 'waiting-for-consent' | 'error' | 'stopped' | 'ended' | 'idle'
  | 'consent-resolved' | 'handed-to-person' | 'continued' | 'page-wait';
export interface BrowserActorFeedEvent { session: string; seq: number; at: number; kind: BrowserActorKind; pageWait?: PageWaitProgress }
/** `call` = the desktop's announcement «tool call `call` runs in `session`» (sent when the step starts). */
export interface BrowserActorFeedFrame { session: string; events: BrowserActorFeedEvent[]; ended: boolean; call?: string }

const SESSION = /^browser-[\w-]{1,80}$/;

/** Pure: the session announced for one of this widget's own calls, or null — a frame for any other call is never adopted
 *  (no «latest session» guess: a widget only follows a session its own step ran in). */
export function announcedSession(frame: BrowserActorFeedFrame | null | undefined, callIds: readonly string[]): { call: string; session: string } | null {
  if (!frame || typeof frame.call !== 'string' || typeof frame.session !== 'string' || !SESSION.test(frame.session)) return null;
  return callIds.includes(frame.call) ? { call: frame.call, session: frame.session } : null;
}

/** Pure: the session the widget follows = the latest step's session (its result's, else the one announced for it). */
export function followedSession(steps: readonly { id: string; session?: string }[], announced: ReadonlyMap<string, string>): string | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!.session ?? announced.get(steps[i]!.id);
    if (s) return s;
  }
  return null;
}

export interface BrowserActorView {
  session: string;
  /** Last seq drawn (survives a restart through the one remembered number). */
  lastSeq: number;
  /** Last kind drawn in this mount (null until one arrives). */
  kind: BrowserActorKind | null;
  ended: boolean;
  pageWait?: PageWaitProgress;
}

type SeqStore = Pick<Storage, 'getItem' | 'setItem'>;

/** The console line the desktop reads: send the session's events after `after`. */
export function browserActorWatchLine(session: string, after: number): string {
  return `${WIDGET_LINE}${JSON.stringify({ kind: 'watch', session, after })}`;
}

/** The console line the desktop reads: «which session does my call run in?» (answered from the desktop's call → session
 *  lookup — so a widget mounted after the step started, or after a restart, still finds it). */
export function browserActorCallLine(call: string): string {
  return `${WIDGET_LINE}${JSON.stringify({ kind: 'watch', call })}`;
}

/** Pure: apply one frame to the view — only the next seq is drawn, in order, once. */
export function foldBrowserActorFrame(view: BrowserActorView, frame: BrowserActorFeedFrame):
  { view: BrowserActorView; drawn: BrowserActorFeedEvent[]; gap: boolean } {
  if (!frame || frame.session !== view.session || view.ended) return { view, drawn: [], gap: false };
  const drawn: BrowserActorFeedEvent[] = [];
  let next = view;
  let gap = false;
  const events = [...(Array.isArray(frame.events) ? frame.events : [])].sort((a, b) => a.seq - b.seq);
  for (const event of events) {
    if (next.ended || !Number.isSafeInteger(event?.seq) || event.seq <= next.lastSeq) continue;
    if (event.seq > next.lastSeq + 1) { gap = true; break; }
    next = { ...next, lastSeq: event.seq, kind: event.kind, pageWait: event.kind === 'page-wait' ? event.pageWait : undefined, ended: event.kind === 'ended' || event.kind === 'stopped' };
    drawn.push(event);
  }
  // The desktop says the session is over (ended while away · unknown id): the card reads «Ended» once.
  if (!gap && frame.ended === true && !next.ended) next = { ...next, kind: next.kind === 'stopped' ? 'stopped' : 'ended', ended: true };
  return { view: next, drawn, gap };
}

/** What the card says for the session's last event (null = nothing beyond the step line). */
export function browserActorWords(view: BrowserActorView | null): string | null {
  switch (view?.kind) {
    case 'waiting-for-consent': return 'Waiting for your OK';
    case 'handed-to-person': return 'Your turn in the browser';
    case 'error': return 'The browser hit an error';
    case 'stopped': return 'Stopped';
    case 'ended': return 'Ended';
    default: return null;
  }
}

/** One widget's connection: remembers lastSeq only · asks after it · draws each next seq once. */
export class BrowserActorFeedClient {
  view: BrowserActorView;
  /** The lastSeq a gap was already re-asked from (the first watch is not a re-ask: a gap right after it asks again). */
  private gapAsked = -1;

  constructor(
    readonly session: string,
    private readonly store: SeqStore | null,
    private readonly write: (line: string) => void,
    private readonly onDraw: (event: BrowserActorFeedEvent | null, view: BrowserActorView) => void = () => {},
  ) {
    const saved = Number(store?.getItem(SEQ_KEY + session) ?? 0);
    this.view = { session, lastSeq: Number.isSafeInteger(saved) && saved > 0 ? saved : 0, kind: null, ended: false };
  }

  connect(): void {
    this.write(browserActorWatchLine(this.session, this.view.lastSeq));
  }

  /** Apply one frame event by event: each drawn event reaches onDraw with the view as of that event (a replay of a consent
   *  wait then its answer shows the wait first — never only the last view). */
  receive(frame: BrowserActorFeedFrame): BrowserActorFeedEvent[] {
    if (!frame || frame.session !== this.session || this.view.ended) return [];
    const drawn: BrowserActorFeedEvent[] = [];
    let gap = false;
    const events = [...(Array.isArray(frame.events) ? frame.events : [])].sort((a, b) => a.seq - b.seq);
    for (const event of events) {
      const step = foldBrowserActorFrame(this.view, { session: frame.session, events: [event], ended: false });
      if (step.gap) { gap = true; break; }
      if (!step.drawn.length) continue;
      this.view = step.view;
      try { this.store?.setItem(SEQ_KEY + this.session, String(step.view.lastSeq)); } catch { /* storage full or blocked: replay restarts lower */ }
      drawn.push(event);
      this.onDraw(event, step.view);
    }
    if (!gap && frame.ended === true && !this.view.ended) {
      this.view = foldBrowserActorFrame(this.view, { session: frame.session, events: [], ended: true }).view;
      this.onDraw(null, this.view);
    }
    // Missed events: ask once more from the last drawn seq (once per seq — a gap that persists does not loop).
    if (gap && this.gapAsked !== this.view.lastSeq) {
      this.gapAsked = this.view.lastSeq;
      this.connect();
    }
    return drawn;
  }
}
