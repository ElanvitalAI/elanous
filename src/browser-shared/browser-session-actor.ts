import type { PageWaitProgress } from './browser-page-wait.js';
// VIEW-BROWSER-AGENT-TAB A1 — the built-in browser agent session as a world actor (rewritten from #43727/#43788 on main's
// actor door #43722). Ordered events with replay · Continue / Stop / Take over through the control inbox · steps and cursor
// are refused while a consent card waits or the person holds the tab · a stalled session routes decide → stop → verify →
// handoff (graphs/browser-session-stall.yaml). Not wired to the pane yet (A2).
import { randomUUID } from 'node:crypto';
import { mkdirSync, watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { nextNode } from '../graph-runner/runner-routing.js';
import {
  drainControlInbox, enqueueControlMemo, enqueueSoftStop, resolveControlInboxDir, type ControlInboxOptions,
} from '../harness/control-inbox.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { readWorldView } from '../resource-ledger/room-view.js';
import { callingSeat, localWorldHost } from '../resource-ledger/world-register.js';
import { actorStateQuietly, loadActorContractPolicy, registerActorQuietly, releaseActorQuietly } from '../worker/actor-register.js';

type StallGraph = { entry_node: string; edges: Parameters<typeof nextNode>[0] };
let stallGraphCache: StallGraph | undefined;
/** graphs/browser-session-stall.yaml — read once; a missing or malformed graph means no automatic recovery (logged). */
function stallGraph(): StallGraph | undefined {
  if (stallGraphCache) return stallGraphCache;
  const graph = readGraphFile(fileURLToPath(new URL('../../graphs/browser-session-stall.yaml', import.meta.url))) as Partial<StallGraph> | null;
  if (!graph || typeof graph.entry_node !== 'string' || !Array.isArray(graph.edges)) return undefined;
  return (stallGraphCache = graph as StallGraph);
}

/** Wake on the control inbox's ready markers (`<inbox>.ready/` · stop and record files): the producer links one per message.
 *  The automatic-mode unit test fails if that layout changes. Returns the unwatch. */
function watchInbox(spaceId: string, onReady: () => void, opts: ControlInboxOptions | undefined, log?: (line: string) => void): () => void {
  const ready = `${resolveControlInboxDir(spaceId, opts ?? {})}.ready`;
  mkdirSync(ready, { recursive: true });
  // Some platforms report no file name (filename = null): then the inbox is checked anyway — a draining no-op is cheap, a
  // dropped Stop is not (#47473 r1 edge ⑤ · the automatic-mode test went RED on msb1).
  const watcher = watch(ready, { persistent: false }, (_event, file) => { if (!file || /^(stop|record-)/.test(String(file))) onReady(); });
  watcher.on('error', (error) => log?.(`Browser inbox watch failed: ${String(error)}`));
  // A file watch is not live the instant it is created (macOS FSEvents starts its stream a little later): a Stop written in
  // that window raises no event. Re-check the inbox shortly after the start, then rely on events (draining is idempotent).
  const settle = [50, 500].map((ms) => setTimeout(onReady, ms).unref());
  return () => { for (const t of settle) clearTimeout(t); watcher.close(); };
}

export type BrowserCommand = 'continue' | 'stop' | 'hand-to-person';
export type BrowserEventKind = 'step' | 'cursor' | 'waiting-for-consent' | 'error' | 'stopped' | 'ended' | 'idle'
  | 'consent-resolved' | 'handed-to-person' | 'continued' | 'page-wait';
export interface BrowserActorEvent {
  session: string;
  seq: number;
  at: number;
  kind: BrowserEventKind;
  detail?: string;
  pageWait?: PageWaitProgress;
}

interface BrowserActorOptions {
  command(command: BrowserCommand): void;
  handoff(): void;
  inbox?: ControlInboxOptions;
  now?: () => number;
  automatic?: boolean;
  log?: (message: string) => void;
  /** Test seam: the stall window (default = the actor contract policy). */
  stallMs?: number;
  /** The world-ledger door (tests inject a failing one). Default: registerActorQuietly. */
  register?: typeof registerActorQuietly;
}

// VIEW-BROWSER-AGENT-TAB A4 — a reconnecting view (the chat's browser widget) names the session it watched: live actors and the
// most recent ended ones (their ordered events are the replay source) are found by session id. Not a second state store —
// the actor's own event list stays the one record; this only remembers where it is.
const RECENT_ENDED = 32;
const sessions = new Map<string, BrowserSessionActor>();
function rememberSession(actor: BrowserSessionActor): void {
  // Re-insert on every call: the map's order is the order of the last change, so ended actors evict in the order they ended.
  sessions.delete(actor.session);
  sessions.set(actor.session, actor);
  const ended = [...sessions.values()].filter((a) => !a.active);
  for (const old of ended.slice(0, Math.max(0, ended.length - RECENT_ENDED))) sessions.delete(old.session);
}

/** The live or recently ended actor of `session`, or undefined (unknown · long gone). */
export function findBrowserSession(session: string): BrowserSessionActor | undefined {
  return sessions.get(session);
}

export class BrowserSessionActor {
  readonly session = `browser-${randomUUID()}`;
  readonly id: string;
  readonly stallMs: number;
  private readonly ledger = resourceLedgerPath();
  private readonly events: BrowserActorEvent[] = [];
  private readonly listeners = new Set<(event: BrowserActorEvent) => void>();
  private stopWatchingInbox?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private running = true;
  private waitingForConsent = false;
  private consentCard?: string;
  /** Open native consent dialogs (beginDialogConsent tokens): only their own settle releases the wait — never idle/error. */
  private dialogConsents = 0;
  /** False while the world row could not be written: the next progress retries (same id — no duplicate row). */
  private registered = false;
  private readonly host: string;
  private personInControl = false;
  // The decision and stop nodes run together. Verification waits for inbox delivery.
  private recoveryNode?: string;
  private readonly by = 'desktop-browser';

  constructor(private readonly options: BrowserActorOptions) {
    // Policy value; tests pass a short window to drive the real timer.
    this.stallMs = options.stallMs ?? loadActorContractPolicy().stallAfterMin * 60_000;
    this.host = localWorldHost();
    this.id = `run:${this.session}@${this.host}`;
    rememberSession(this);
    this.ensureRegistered();
    if (options.automatic !== false) {
      try {
        this.stopWatchingInbox = watchInbox(this.session, () => {
          try { this.drainInbox(); }
          catch (error) { options.log?.(`Browser inbox delivery failed: ${String(error)}`); }
        }, options.inbox, options.log);
      } catch (error) { options.log?.(`Could not watch the browser inbox: ${String(error)}`); }
    }
  }

  get active(): boolean { return this.running; }

  /** The world row exists (or registration is still being retried on progress). */
  get hasWorldRow(): boolean { return this.registered; }

  private ensureRegistered(): void {
    if (this.registered || !this.running) return;
    this.registered = (this.options.register ?? registerActorQuietly)({
      id: this.id, kind: 'run', host: this.host, owner: callingSeat() ?? undefined,
      purpose: 'Built-in browser agent session', placement: 'local',
    }, this.by);
    if (!this.registered) this.options.log?.('Could not register the browser actor; retrying on the next step');
  }

  get mayProceed(): boolean { return this.running && !this.waitingForConsent && !this.personInControl; }

  /** A consent card or native dialog is open: the bridge refuses new agent actions until it settles (handoff is the pane's). */
  get awaitingConsent(): boolean { return this.running && this.waitingForConsent; }

  private now(): number { return this.options.now?.() ?? Date.now(); }

  publish(kind: BrowserEventKind, detail?: string, adapt?: () => void, pageWait?: PageWaitProgress): boolean {
    if (!this.running) return false;
    const progress = kind === 'step' || kind === 'cursor' || kind === 'page-wait';
    if (progress && !this.mayProceed) return false;
    if (kind === 'waiting-for-consent') this.waitingForConsent = true;
    else if ((kind === 'idle' || kind === 'error' || kind === 'consent-resolved') && !this.consentCard && this.dialogConsents === 0) this.waitingForConsent = false;
    if (progress) this.ensureRegistered();
    const event = { session: this.session, seq: this.events.length + 1, at: this.now(), kind, detail, ...(pageWait ? { pageWait } : {}) };
    this.events.push(event);
    if (progress) actorStateQuietly(this.id, 'working', this.by);
    else if (kind === 'waiting-for-consent') actorStateQuietly(this.id, 'needs-approval', this.by);
    else if (!this.waitingForConsent && (kind === 'idle' || kind === 'error' || kind === 'consent-resolved'
      || kind === 'handed-to-person' || kind === 'continued')) actorStateQuietly(this.id, 'idle', this.by);
    if (progress) this.armStallTimer(this.stallMs);
    else clearTimeout(this.timer); // idle · consent · handoff: nothing in flight to supervise
    adapt?.();
    for (const listener of this.listeners) this.deliver(listener, event);
    return true;
  }

  /** The stall check after the last progress event. It re-arms itself until the session ends or recovery starts: a timer
   *  that fires early (the event is not yet stale) or a check that throws must never leave the session unsupervised. */
  private armStallTimer(delayMs: number): void {
    clearTimeout(this.timer);
    if (this.options.automatic === false || !this.running) return;
    this.timer = setTimeout(() => {
      try {
        this.supervise();
        this.drainInbox();
      } catch (error) {
        this.options.log?.(`Browser stall recovery failed: ${String(error)}`);
      }
      this.rearmStallCheck();
    }, Math.max(1, delayMs)).unref();
  }

  /** After a stall check: wait out the rest of the stall window of the last progress event (or a full window after an
   *  error), unless the session ended, recovery is under way or the last event is not progress. */
  private rearmStallCheck(): void {
    const last = this.events.at(-1);
    if (!this.running || this.recoveryNode || !last || (last.kind !== 'step' && last.kind !== 'cursor')) return;
    let rest = this.stallMs;
    try { rest = this.stallMs - (this.now() - last.at); } catch { /* clock unreadable: a full window, then check again */ }
    this.armStallTimer(rest > 0 ? rest : this.stallMs);
  }

  /** Native dialogs settle in this process, without a file-backed decision card. The returned settle is the ONLY way this
   *  dialog's wait ends (idle or error events do not release it); calling it twice is a no-op. */
  beginDialogConsent(): (() => void) | undefined {
    if (!this.mayProceed) return;
    this.dialogConsents += 1;
    this.publish('waiting-for-consent');
    let settled = false;
    return () => {
      if (settled) return;
      settled = true;
      this.dialogConsents -= 1;
      this.publish('consent-resolved');
    };
  }

  waitForConsent(cardId: string, adapt?: () => void): void {
    if (!this.running) return;
    this.consentCard = cardId;
    this.publish('waiting-for-consent', cardId, adapt);
  }

  enqueueConsentAnswer(cardId: string): void {
    if (!this.running) return;
    enqueueControlMemo(this.session, { version: 1, kind: 'consent-answer', urgency: 'normal', body: cardId }, this.options.inbox);
  }

  subscribe(listener: (event: BrowserActorEvent) => void, after = 0): () => void {
    for (const event of this.events.slice(after)) this.deliver(listener, event);
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private deliver(listener: (event: BrowserActorEvent) => void, event: BrowserActorEvent): void {
    try { listener(event); }
    catch (error) { this.options.log?.(`Browser event subscriber failed: ${String(error)}`); }
  }

  /** The pane's own state machine handed the tab to the person (toolbar Take over · sign-in wall · agent request):
   *  mirror it for viewers and the progress gate — no command is sent back (the pane already acted). */
  markHandedToPerson(): void {
    if (!this.running || this.personInControl) return;
    this.personInControl = true;
    this.publish('handed-to-person');
  }

  /** The agent took the tab back through the pane after the person's Done: mirror it — no command is sent back. */
  markContinued(): void {
    if (!this.running || !this.personInControl) return;
    this.personInControl = false;
    this.publish('continued');
  }

  enqueue(command: BrowserCommand): void {
    if (!this.running) return;
    if (command === 'stop') enqueueSoftStop(this.session, this.options.inbox);
    else enqueueControlMemo(this.session, command, this.options.inbox);
  }

  drainInbox(): void {
    if (!this.running) return;
    const inbox = drainControlInbox(this.session, this.options.inbox);
    if (inbox.stop) {
      this.personInControl = true;
      try { this.options.command('stop'); }
      finally { this.end('stopped'); }
      if (this.recoveryNode === 'verify') {
        let graph: StallGraph | undefined;
        try { graph = stallGraph(); } catch (error) { this.options.log?.(`Browser stall graph unreadable: ${String(error)}`); }
        this.recoveryNode = graph && nextNode(graph.edges, this.recoveryNode, 'ok', this.hasLiveRow() ? 'still-live' : 'released');
        if (this.recoveryNode === 'handoff') this.options.handoff();
        else this.options.log?.(`Could not verify browser actor release: ${this.id}`);
      }
      return;
    }
    for (const { body, structured } of inbox.memoEntries ?? []) {
      if (structured) {
        if (structured.kind === 'consent-answer' && body === this.consentCard) {
          this.consentCard = undefined;
          this.waitingForConsent = this.dialogConsents > 0;
          this.publish('consent-resolved', body);
        }
      } else if (body === 'hand-to-person') {
        this.options.command(body);
        // The command may already have mirrored the handoff back (markHandedToPerson): one event, not two.
        if (!this.personInControl) {
          this.personInControl = true;
          this.publish('handed-to-person');
        }
      } else if (body === 'continue') {
        this.options.command(body);
        if (this.personInControl) {
          this.personInControl = false;
          this.publish('continued');
        }
      }
    }
  }

  supervise(): boolean {
    const last = this.events.at(-1);
    if (!this.running || this.recoveryNode || !last || (last.kind !== 'step' && last.kind !== 'cursor')
      || this.now() - last.at < this.stallMs) return false;
    let graph: StallGraph | undefined;
    try { graph = stallGraph(); } catch (error) { this.options.log?.(`Browser stall graph unreadable: ${String(error)}`); }
    if (!graph) return false;
    const stop = nextNode(graph.edges, graph.entry_node, 'ok', 'stalled');
    if (stop !== 'stop') return false;
    this.enqueue('stop');
    this.recoveryNode = nextNode(graph.edges, stop, 'ok');
    this.options.log?.(`Browser stall detected after event ${last.seq}; stop queued for ${this.id}`);
    return true;
  }

  hasLiveRow(): boolean {
    return readWorldView(this.ledger, new Date()).actors
      .some(row => row.id === this.id && row.declaredState !== 'off');
  }

  end(reason: 'stopped' | 'ended' = 'ended'): void {
    if (this.running) {
      this.publish(reason);
      this.running = false;
      clearTimeout(this.timer);
      this.stopWatchingInbox?.();
      this.listeners.clear();
      rememberSession(this);
    }
    if (this.registered) releaseActorQuietly(this.id, this.by);
  }
}
