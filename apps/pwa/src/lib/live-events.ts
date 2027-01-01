import type { DaemonClient } from './daemon-client';
import { debugLog } from './debug';

/** ONE-LIVE-LINE — all of a page's live news (/v1/events) over one connection. A browser opens six to a computer, and each lasting
 *  one takes a place that a photo or a page then waits for. Whoever wants news says which topics; the line asks for all of them.
 *  It comes back by itself after a break. A page nobody looks at lets its line go, so that many tabs do not use up the six.
 *  The service does not send again what was missed: `onBack` is the moment to ask anew. */
export interface LiveWants {
  readonly topics: readonly string[];
  /** One event as it came: «event: …\ndata: …». */
  readonly onEvent: (block: string) => void;
  /** The line is open again after a time in which news may have been missed. */
  readonly onBack?: () => void;
  /** The line broke or could not be opened; said once until it is open again. `status` when the service answered with one. */
  readonly onBroken?: (why: { status?: number; message: string }) => void;
}

const FIRST_PAUSE_MS = 1_000; // not-policy: a break of a moment is over at once
const LONGEST_PAUSE_MS = 30_000; // not-policy: a service that is away is asked twice a minute
const SILENT_MS = 20_000; // not-policy: the service says «ping» every 5 seconds, so four missing ones are a dead line
const HIDDEN_MS = 3_000; // not-policy: a short look at another tab does not close the line

const hidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

class LiveLine {
  private readonly wants = new Set<LiveWants>();
  private readonly topics = new Set<string>();
  /** Who has heard this line before: only they can have missed something. */
  private readonly heard = new WeakSet<LiveWants>();
  private line: AbortController | null = null;
  private open = false;
  private soon: object | null = null;
  private unseen: ReturnType<typeof setTimeout> | null = null;
  private page: Document | null = null;

  constructor(private readonly client: Pick<DaemonClient, 'fetchResponse'>) {}

  add(want: LiveWants): () => void {
    this.wants.add(want);
    if (!this.page && typeof document !== 'undefined' && typeof document.addEventListener === 'function') { this.page = document; this.page.addEventListener('visibilitychange', this.looked); }
    const more = want.topics.filter((topic) => !this.topics.has(topic));
    for (const topic of more) this.topics.add(topic);
    if (hidden()) this.heard.add(want); // what comes until it is seen is missed
    if (more.length || !this.line) this.openAnew();
    else if (this.open) this.heard.add(want);
    return () => { if (this.wants.delete(want) && !this.wants.size) this.close(); };
  }

  private readonly looked = (): void => {
    if (this.unseen) clearTimeout(this.unseen);
    this.unseen = null;
    if (!hidden()) { if (!this.open) this.openAnew(); return; }
    this.unseen = setTimeout(() => { this.unseen = null; this.letGo(); }, HIDDEN_MS); // wait-reason: a short look at another tab does not close the line
  };

  /** Opens with what is wanted now. All who ask in one go share one opening. A page nobody looks at opens when it is seen. */
  openAnew(): void {
    if (!this.wants.size || this.soon || hidden()) return;
    const mine = this.soon = {};
    queueMicrotask(() => {
      if (this.soon !== mine) return;
      this.soon = null;
      this.line?.abort(); this.open = false;
      const line = this.line = new AbortController();
      void this.keep(line.signal);
    });
  }

  private letGo(): void {
    this.soon = null;
    this.line?.abort();
    this.line = null; this.open = false;
  }

  private close(): void {
    this.letGo();
    this.topics.clear();
    if (this.unseen) clearTimeout(this.unseen);
    this.unseen = null;
    this.page?.removeEventListener?.('visibilitychange', this.looked);
    this.page = null;
  }

  private tell(say: (want: LiveWants) => void): void {
    for (const want of [...this.wants]) try { say(want); } catch (error) { debugLog('webterm.live-line.listener-failed', { error: String(error) }); }
  }

  private async keep(stopped: AbortSignal): Promise<void> {
    const path = `/v1/events?topics=${[...this.topics].join(',')}`;
    let pause = FIRST_PAUSE_MS, told = false;
    while (!stopped.aborted) {
      let why: { status?: number; message: string } = { message: 'the line ended' };
      try {
        await this.read(path, stopped, () => {
          pause = FIRST_PAUSE_MS; told = false; this.open = true;
          this.tell((want) => { if (this.heard.has(want)) want.onBack?.(); this.heard.add(want); });
        });
      } catch (error) { why = error instanceof Refused ? { status: error.status, message: error.message } : { message: error instanceof Error ? error.message : String(error) }; }
      if (stopped.aborted) return;
      this.open = false;
      debugLog('webterm.live-line.broken', { ...why, pause });
      if (!told) { told = true; const said = why; this.tell((want) => want.onBroken?.(said)); }
      if (why.status !== undefined && why.status < 500) pause = LONGEST_PAUSE_MS; // refused: asking again soon changes nothing
      await rest(pause, stopped);
      pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
    }
  }

  private async read(path: string, stopped: AbortSignal, opened: () => void): Promise<void> {
    const once = new AbortController(), stop = (): void => once.abort();
    stopped.addEventListener('abort', stop, { once: true });
    let silent = setTimeout(stop, SILENT_MS);
    try {
      const response = await this.client.fetchResponse(path, { headers: { accept: 'text/event-stream' }, signal: once.signal });
      if (!response.ok || !response.body) throw new Refused(response.status, `${response.status}: ${await response.text()}`);
      if (stopped.aborted) return;
      opened();
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let left = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped.aborted) return;
        clearTimeout(silent); silent = setTimeout(stop, SILENT_MS);
        const blocks = (left + decoder.decode(value, { stream: true })).split('\n\n');
        left = blocks.pop() ?? '';
        for (const block of blocks) if (!block.startsWith(':')) this.tell((want) => want.onEvent(block));
      }
    } finally { clearTimeout(silent); stopped.removeEventListener('abort', stop); }
  }
}

class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Waits, but not once the network is back. */
function rest(ms: number, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const page = typeof window === 'undefined' || typeof window.addEventListener !== 'function' ? null : window;
    const done = (): void => {
      clearTimeout(timer); stopped.removeEventListener('abort', done);
      page?.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, ms); // wait-reason: a service that is away is not asked in a tight loop
    stopped.addEventListener('abort', done, { once: true });
    page?.addEventListener('online', done);
  });
}

const lines = new WeakMap<object, LiveLine>();

export function subscribeLiveEvents(client: Pick<DaemonClient, 'fetchResponse'>, want: LiveWants): () => void {
  let line = lines.get(client);
  if (!line) lines.set(client, line = new LiveLine(client));
  return line.add(want);
}

/** The address or the key changed: the line is opened with the new one. */
export const reopenLiveEvents = (client: object): void => lines.get(client)?.openAnew();
