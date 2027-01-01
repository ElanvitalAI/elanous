/**
 * SessionsService — on-disk 세션 스토어(`/v1/sessions/store`) 폴링 + SSE + 캐시.
 *
 * cross-device picker (PR #4.5) 의 데이터 source. PWA 파리티 P1(2026-07-12):
 * 구 in-memory `GET /v1/sessions` 소비를 제거하고 `SessionsStoreApi` 에
 * 위임 — 채팅 picker 와 `/sessions` 페이지가 같은 on-disk 진실원을 본다
 * (텔레그램/CLI 세션 누락 해소). 폴링은 두 cadence:
 *  - **active** (10s) — picker 가 mount 되어있을 때
 *  - **idle** (60s) — picker 닫혀있어도 워크스페이스 strip 의 chat 라벨
 *    update 위해 background poll
 * 여기에 라이브 세션 SSE(S3a · `session.created/updated`)를 얹어 생성/갱신
 * 시 <1s 반영 — 폴링은 SSE 불가 환경 폴백.
 *
 * subscribe / forceRefresh 가 모두 in-flight 폴링을 dedupe — 두 picker
 * 가 동시에 force 해도 한 번만 fetch.
 */

import { DaemonClient } from './daemon-client';
import { SessionsStoreApi, type SessionStoreCard } from './sessions-store-api';
import { debugLog } from './debug';
import { subscribeLiveEvents } from './live-events';

export type SessionOrigin = 'cli' | 'pwa' | 'tg' | 'dc';

export interface SessionSummary {
  id: string;
  msgCount: number;
  lastTurnAt: string;
  title?: string;
  lastMsgPreview?: string;
  origin?: SessionOrigin;
  /** An answer is being written on that computer now, whichever device asked. */
  running?: boolean;
  turn?: 'running' | 'waiting-for-you' | null;
}

export interface SessionsServiceOpts {
  /** Active poll cadence (ms). Default 10s. */
  activeIntervalMs?: number;
  /** Idle poll cadence (ms). Default 60s. */
  idleIntervalMs?: number;
}

const DEFAULT_ACTIVE_MS = 10_000;
const DEFAULT_IDLE_MS = 60_000;
/** SSE 다발 이벤트 coalesce — 턴 중 메시지 연속 append 시 refresh 폭주 방지. */
const SSE_DEBOUNCE_MS = 500;

const KNOWN_ORIGINS: ReadonlySet<string> = new Set(['cli', 'pwa', 'tg', 'dc']);

/** SessionStoreCard → picker 용 SessionSummary. origin 이 없으면 coarse
 *  source(cli/telegram)에서 유도 — 구세대 세션도 뱃지가 비지 않게. */
export function cardToSummary(card: SessionStoreCard): SessionSummary {
  let origin: SessionOrigin | undefined;
  if (card.origin && KNOWN_ORIGINS.has(card.origin)) {
    origin = card.origin as SessionOrigin;
  } else if (card.source === 'telegram') {
    origin = 'tg';
  } else if (card.source === 'cli') {
    origin = 'cli';
  }
  const preview = (card.preview ?? '').trim();
  return {
    id: card.id,
    msgCount: card.messageCount,
    lastTurnAt: card.updatedAt,
    ...(card.title ? { title: card.title } : {}),
    ...(preview ? { lastMsgPreview: preview } : {}),
    ...(origin ? { origin } : {}),
    ...(card.turn !== undefined ? { turn: card.turn, running: card.turn !== null } : {}),
  };
}

export class SessionsService {
  private readonly api: SessionsStoreApi;
  private cache: SessionSummary[] = [];
  private listError: false | 'away' | 'failed' = false;
  private receivedList = false;
  private listeners = new Set<() => void>();
  /** Reference count of subscribers requesting "active" polling
   *  (e.g. picker mount). 0 = idle. */
  private activeCount = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Current poll interval — track so we can compare on cadence change. */
  private currentIntervalMs: number | null = null;
  /** In-flight fetch promise so concurrent callers dedupe. */
  private inFlight: Promise<void> | null = null;
  private leaveLine: (() => void) | null = null;
  private sseDebounce: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private eventVersion = 0;
  private turnEvents = new Map<string, { version: number; turn: SessionSummary['turn'] }>();
  private refreshAgain = false;

  constructor(
    private readonly client: DaemonClient,
    private readonly opts: Required<SessionsServiceOpts> = {
      activeIntervalMs: DEFAULT_ACTIVE_MS,
      idleIntervalMs: DEFAULT_IDLE_MS,
    },
  ) {
    this.api = new SessionsStoreApi(client);
  }

  /** Read-only snapshot of the latest fetched list. May be stale —
   *  subscribers should re-render on subscribe callback rather than
   *  polling list() themselves. */
  list(): readonly SessionSummary[] {
    return this.cache;
  }

  /** Distinguish a failed list read from a successful empty list. */
  hasListError(): boolean {
    return this.listError !== false;
  }

  /** Nobody answered at all: Elanous is being opened again (an update, a move between Windows and Ubuntu). The list asks again by itself. */
  isAway(): boolean { return this.listError === 'away'; }

  hasReceivedList(): boolean { return this.receivedList; }

  /** Begin background polling at the configured idle cadence + SSE
   *  push 채널. Multiple starts are idempotent.
   *
   *  SSG note (Next 15 `output: 'export'`): the build-time prerender
   *  pass runs hooks in Node where `window` is undefined AND the
   *  DaemonClient's `baseUrl` is empty (no origin to inject yet). A
   *  fetch on a relative URL then fails in Node's fetch with
   *  `TypeError: Failed to parse URL`. Skip polling during SSG
   *  entirely; the client-side first render (in `getSessionsService`)
   *  sees `typeof window === 'object'` and goes through the normal
   *  start path. */
  start(): void {
    if (this.disposed) return;
    if (this.timer) return;
    if (typeof window === 'undefined') return;
    this.scheduleTimer();
    this.openEventStream();
    // Kick a refresh immediately so the first subscriber doesn't wait
    // an interval before seeing data.
    void this.forceRefresh();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.currentIntervalMs = null;
    }
    this.closeEventStream();
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.listeners.clear();
  }

  /** Bump active-poll cadence while a picker is mounted. Returns a
   *  release function (idempotent). */
  enterActive(): () => void {
    this.activeCount += 1;
    this.scheduleTimer();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.scheduleTimer();
    };
  }

  /** Subscribe to cache mutations. Returns unsubscribe. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Force an immediate fetch. Concurrent calls dedupe to a single
   *  in-flight request. */
  forceRefresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    const p = this.fetchAndStore().finally(() => {
      this.inFlight = null;
      if (this.refreshAgain && !this.disposed) { this.refreshAgain = false; void this.forceRefresh(); }
    });
    this.inFlight = p;
    return p;
  }

  /** DELETE /v1/sessions/store/:id then refresh. on-disk 영구 삭제 —
   *  서버가 in-flight abort + in-memory forget 을 동반하므로 picker 와
   *  `/sessions` 페이지 삭제 의미론이 일치한다. */
  async forget(sessionId: string): Promise<void> {
    debugLog('webterm.sessions.forget', { sessionId });
    await this.api.delete(sessionId);
    await this.forceRefresh();
  }

  // --- internals ----------------------------------------------------

  private scheduleTimer(): void {
    if (this.disposed) return;
    const desired = this.activeCount > 0
      ? this.opts.activeIntervalMs
      : this.opts.idleIntervalMs;
    if (this.currentIntervalMs === desired && this.timer) return;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.currentIntervalMs = desired;
    this.timer = setInterval(() => {
      void this.forceRefresh();
    }, desired);
  }

  /** 라이브 세션 SSE(S3a) — session.created/updated 를 coalesce 해 silent
   *  refresh. 실패/미지원이면 조용히 폴링만으로 동작(폴백). */
  private openEventStream(): void {
    if (this.leaveLine || this.disposed) return;
    this.leaveLine = subscribeLiveEvents(this.client, {
      topics: ['session.'],
      onBack: () => { if (this.inFlight) this.refreshAgain = true; else void this.forceRefresh(); },
      onEvent: (block) => {
        if (!/^event: ?session\.(created|updated)$/m.test(block)) return;
        try {
          const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
          const detail = JSON.parse(data)?.detail;
          if (typeof detail?.sessionId === 'string' && (detail.turn === 'running' || detail.turn === 'waiting-for-you' || detail.turn === null)) {
            const turn = detail.turn as SessionSummary['turn'];
            const running = turn !== null;
            this.turnEvents.set(detail.sessionId, { version: ++this.eventVersion, turn });
            const index = this.cache.findIndex((s) => s.id === detail.sessionId);
            if (index >= 0 && this.cache[index]!.turn !== turn) {
              this.cache = this.cache.map((s, i) => i === index ? { ...s, running, turn } : s);
              for (const fn of this.listeners) try { fn(); } catch { /* one listener cannot hold news */ }
            }
          }
        } catch { /* malformed news must not change the last known state */ }
        if (this.sseDebounce) clearTimeout(this.sseDebounce);
        this.sseDebounce = setTimeout(() => {
          if (this.inFlight) this.refreshAgain = true; else void this.forceRefresh();
        }, SSE_DEBOUNCE_MS);
      },
    });
  }

  private closeEventStream(): void {
    if (this.sseDebounce) {
      clearTimeout(this.sseDebounce);
      this.sseDebounce = null;
    }
    this.leaveLine?.();
    this.leaveLine = null;
  }

  private async fetchAndStore(): Promise<void> {
    const version = this.eventVersion;
    try {
      const body = await this.api.list();
      if (body?.ok === false) throw new Error('Session store reported a list failure');
      if (!Array.isArray(body?.sessions)) throw new Error('Session store returned no list');
      const cards = body.sessions;
      const first = !this.receivedList;
      this.receivedList = true;
      const next = cards.map((card) => {
        const summary = cardToSummary(card);
        const event = this.turnEvents.get(card.id);
        return event && event.version > version ? { ...summary, turn: event.turn, running: event.turn !== null } : summary;
      });
      for (const [id, event] of this.turnEvents) if (event.version <= version) this.turnEvents.delete(id);
      const recovered = this.listError !== false;
      this.listError = false;
      // Skip notify when shape is identical (cheap stringify check —
      // list 가 작아 cost 무시할 만함). 빈번한 idle poll 시 React
      // re-render 폭발 방지.
      if (sameShape(this.cache, next) && !recovered && !first) return;
      this.cache = next;
      for (const fn of this.listeners) {
        try { fn(); } catch { /* listener must not break poll loop */ }
      }
    } catch (err) {
      debugLog('webterm.sessions.fetch.error', { err: String(err) });
      // Keep stale cache, but never present a failed read as a successful empty list.
      const how = err instanceof TypeError ? 'away' : 'failed'; // the browser's word for «no answer»
      if (this.listError !== how) {
        this.listError = how;
        for (const fn of this.listeners) {
          try { fn(); } catch { /* listener must not break poll loop */ }
        }
      }
    }
  }
}

function sameShape(a: SessionSummary[], b: SessionSummary[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.msgCount !== y.msgCount ||
      x.lastTurnAt !== y.lastTurnAt ||
      x.title !== y.title ||
      x.lastMsgPreview !== y.lastMsgPreview ||
      x.origin !== y.origin ||
      x.running !== y.running || x.turn !== y.turn
    ) {
      return false;
    }
  }
  return true;
}

/** SessionsService singleton — 한 PWA 인스턴스에서 다중 picker 가 같은
 *  cache 를 공유하도록 한다. DaemonClient 가 reconfig 되면 재생성.
 *
 *  React hook (`useSessions` · `useSessionsActive`) 는 별도 파일
 *  `apps/pwa/src/lib/use-sessions.ts` 에서 이 함수를 호출. SessionsService
 *  자체는 framework-agnostic (Bun 테스트에서 react 없이 import 가능). */
let singleton: { client: DaemonClient; svc: SessionsService } | null = null;

export function getSessionsService(client: DaemonClient): SessionsService {
  if (singleton && singleton.client === client) return singleton.svc;
  if (singleton) singleton.svc.dispose();
  const svc = new SessionsService(client);
  // Skip caching the singleton during SSG — when the client side
  // hydrates with a real DaemonClient (window.location.origin baseUrl)
  // we want `getSessionsService` to rebuild the service so its
  // `start()` actually kicks off polling. If we cached an SSG-built
  // svc the client would receive a no-op singleton on hydrate.
  if (typeof window !== 'undefined') {
    singleton = { client, svc };
  }
  svc.start();
  return svc;
}

export function _resetSessionsServiceSingletonForTest(): void {
  if (singleton) singleton.svc.dispose();
  singleton = null;
}
