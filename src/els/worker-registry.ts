// WORKER-UNIFY-E2E-ONE-REGISTRY — 한 레지스트리 투영(독자 상태 0):
// eln · shell · pod · mission 작업자를 Nexus WorkerRegistryStore(SQLite WAL) 위에 투영해
// 한 목록(els 탭)으로 조회하고, 한 문(stop)으로 중지하고, 완료 사건을 한 형식으로 수신한다.
// 완료 경계 코드 = 내부 문서 `WORKER-UNIFY` §4-2(계약)·§4-7(탭)·§4-8(place).
//
// 독자 상태 0: 작업자 행·상태·watch 원장의 유일한 진실원은 Nexus WorkerRegistryStore 다.
// 이 모듈은 장치별 live stop 핸들과 완료 구독자만 들고, list()/size()/state/badge/watch 는
// 전부 WorkerRegistryStore 에서 직접 읽고 쓴다(읽기·쓰기 실패 시 fail-closed).

import { debug } from '../debug/log.js';
import { workerStateBadge, type WorkerBadgeProjection } from '../nexus/worker-registry/els-report.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { BindingKind, WorkerKind, WorkerRole, WorkerRow, WorkerWatchEvent } from '../nexus/worker-registry/types.js';
import type { WorkerState } from '../worker/contract.js';

/** 장치 6종 — WORKER-UNIFY §1 지도의 이 호스트 작업자 곁가지 + BROWSER-WORKER-KIND. */
export const WORKER_SOURCE_KINDS = ['eln', 'shell', 'pod', 'mission', 'script', 'browser'] as const;
export type WorkerSourceKind = (typeof WORKER_SOURCE_KINDS)[number] | 'cli';

/** §4-2 상태는 공통 계약을 정본으로 사용한다. */
export { WORKER_STATES } from '../worker/contract.js';
export type { WorkerState } from '../worker/contract.js';

/** 완료 사건 결과 — done(자연 완료) · failed(실패) · stopped(한 문 중지). */
export const WORKER_COMPLETION_OUTCOMES = ['done', 'failed', 'stopped'] as const;
export type WorkerCompletionOutcome = (typeof WORKER_COMPLETION_OUTCOMES)[number];

/** §4-8 물리 위치 — 논리 트리(워크스페이스/탭)와 섞지 않는다. */
export interface WorkerPlace {
  readonly runtime: 'process' | 'pod' | 'browser';
  readonly host?: string;
}

/** 등록 계약 — 장치별 어댑터(els 원장 · ShellRegistry · Pod Job · agent-mission)가 구현한다. */
export interface UnifiedWorker {
  readonly id: string;
  readonly kind: WorkerSourceKind;
  readonly title: string;
  readonly host: string | null;
  readonly owner?: string;
  readonly role?: WorkerRole;
  readonly bindings?: readonly BindingKind[];
  readonly capabilities?: Readonly<Record<string, unknown>>;
  readonly place?: Readonly<WorkerPlace>;
  readonly state: WorkerState;
  /** 장치별 죽이기 앞면(els close · ShellKill · Job 주인 stop · terminateMissionProcessTree). */
  stop(reason?: string): void;
  /** 장치 완료 신호(§2-2 완료 경로 3) — 결과와 사유. */
  onCompletion(cb: (outcome: WorkerCompletionOutcome, reason: string | null) => void): { dispose(): void };
}

/** 완료 이벤트 한 형식 — 4종이 모두 이 꼴로 흘러나간다. */
export interface WorkerCompletionEvent {
  readonly workerId: string;
  readonly kind: WorkerSourceKind;
  readonly outcome: WorkerCompletionOutcome;
  readonly reason: string | null;
  readonly at: string;
}

/** 한 목록의 행 — els 탭이 그리는 대상 (Nexus WorkerRegistryStore 투영). */
export interface WorkerListRow {
  readonly id: string;
  readonly kind: WorkerSourceKind;
  readonly title: string;
  readonly host: string | null;
  readonly place: Readonly<WorkerPlace> | null;
  readonly state: WorkerState;
}

export interface UnifiedWorkerRegistry {
  register(worker: UnifiedWorker): void;
  /** Attach a process-local stop handle to an existing shared-store row. */
  attachExisting?(worker: UnifiedWorker): void;
  list(): readonly WorkerListRow[];
  /** 한 문 — 4종 모두 이 문 하나로 중지. 모르는 id 는 false(사건 없음). */
  stop(id: string, reason?: string): boolean;
  /** WORKER-UNIFY-STALL-DOOR-ONE — this process holds the worker's live stop handle (a row registered elsewhere does not). */
  owns?(id: string): boolean;
  onCompletion(cb: (event: WorkerCompletionEvent) => void): { dispose(): void };
  size(): number;
  dispose(): void;
  /** Nexus 원장 상태 갱신(실패 시 throw — fail-closed). */
  updateState?(id: string, state: WorkerState): boolean;
  /** Nexus watch 원장 조회. */
  watchEvents?(sinceSeq?: number): readonly WorkerWatchEvent[];
  /** CLI-WORKER-SOCKET-COMMANDS — one operator input to a worker (send · steer · answer) as a watch row; `detail` names the step, never its text. */
  recordInput?(id: string, detail: string, eventId?: string): boolean;
  /** 하이브리드 자리 배지 투영. */
  badgeFor?(id: string): WorkerBadgeProjection | null;
}

export interface UnifiedWorkerRegistryOpts {
  /** 주입 시계 — 시험 결정성. */
  readonly now?: () => Date;
  /** 공유 Nexus WorkerRegistryStore — 지정 시 해당 원장의 순수 투영으로 동작(독자 상태 0). */
  readonly store?: WorkerRegistryStore;
  /** 미등록 호스트를 원장에 자동 upsert 할지 여부(내부 기본 store 는 true, 외부 store 는 기본 false). */
  readonly autoRegisterHosts?: boolean;
  /**
   * 완료 알림 전달 실패 관측(WORKER-UNIFY-DONE-NOTIFY 실패 경로) — 구독자가 던지면 사건 흐름은 이어가고
   * 그 구독자 몫의 미도착을 여기로 한 번 알린다. 기본 = debug `worker.completion` delivery-failed(warn).
   */
  readonly onDeliveryFailure?: (event: WorkerCompletionEvent, error: unknown) => void;
}

const SOURCE_TO_NEXUS_KIND: Readonly<Record<WorkerSourceKind, WorkerKind>> = {
  eln: 'pane-agent',
  shell: 'shell',
  script: 'script',
  pod: 'cli',
  cli: 'cli',
  mission: 'inline-agent',
  browser: 'browser',
};

const NEXUS_TO_SOURCE_KIND: Readonly<Record<WorkerKind, WorkerSourceKind>> = {
  'pane-agent': 'eln',
  'shell': 'shell',
  'script': 'script',
  'cli': 'pod',
  'inline-agent': 'mission',
  'browser': 'browser',
  'elan': 'mission', // an Elan shows in the els ledger as a mission (its organs are their own rows)
};

export function isWorkerSourceKind(value: string): value is WorkerSourceKind {
  return value === 'cli' || (WORKER_SOURCE_KINDS as readonly string[]).includes(value);
}

export function mapSourceKindToNexus(kind: WorkerSourceKind): WorkerKind {
  return SOURCE_TO_NEXUS_KIND[kind];
}

export function mapNexusKindToSource(kind: WorkerKind): WorkerSourceKind {
  return NEXUS_TO_SOURCE_KIND[kind];
}

function encodePlace(place: Readonly<WorkerPlace> | undefined): string | undefined {
  if (!place) return undefined;
  return JSON.stringify(place);
}

function decodePlace(isolation: string | null): Readonly<WorkerPlace> | null {
  if (!isolation) return null;
  try {
    const parsed = JSON.parse(isolation) as { runtime?: unknown; host?: unknown };
    if (parsed && (parsed.runtime === 'pod' || parsed.runtime === 'process' || parsed.runtime === 'browser')) {
      return typeof parsed.host === 'string'
        ? { runtime: parsed.runtime, host: parsed.host }
        : { runtime: parsed.runtime };
    }
  } catch {
    if (isolation === 'pod' || isolation === 'process' || isolation === 'browser') return { runtime: isolation };
  }
  return null;
}

function sourceKindForRow(row: WorkerRow): WorkerSourceKind {
  if (row.kind === 'cli' && row.isolation) {
    try {
      const value = JSON.parse(row.isolation) as { sourceKind?: unknown };
      if (value.sourceKind === 'cli') return 'cli';
    } catch { /* legacy isolation values have no source marker */ }
  }
  return mapNexusKindToSource(row.kind);
}

function projectRow(row: WorkerRow): WorkerListRow {
  return {
    id: row.id,
    kind: sourceKindForRow(row),
    title: row.goal ?? row.command ?? row.id,
    host: row.host,
    place: decodePlace(row.isolation),
    state: row.actualState,
  };
}

/** Nexus WorkerRegistryStore 위의 순수 투영 레지스트리(독자 상태 0). */
export function createUnifiedWorkerRegistry(opts: UnifiedWorkerRegistryOpts = {}): UnifiedWorkerRegistry {
  const now = opts.now ?? (() => new Date());
  const ownsStore = !opts.store;
  const store = opts.store ?? new WorkerRegistryStore(':memory:', now);
  const autoRegisterHosts = opts.autoRegisterHosts ?? ownsStore;
  const onDeliveryFailure = opts.onDeliveryFailure ?? ((event: WorkerCompletionEvent, error: unknown): void => {
    debug.log('worker.completion', 'delivery-failed', { ...event, error: String(error).slice(0, 160) }, { level: 'warn' });
  });

  // Live adapter callbacks only — zero independent worker state or row map.
  const stopHandles = new Map<string, (reason?: string) => void>();
  const completionDisposers = new Map<string, () => void>();
  const ownedIds = new Set<string>();
  const subs = new Set<(event: WorkerCompletionEvent) => void>();

  const emit = (workerId: string, kind: WorkerSourceKind, outcome: WorkerCompletionOutcome, reason: string | null): void => {
    const event: WorkerCompletionEvent = { workerId, kind, outcome, reason, at: now().toISOString() };
    for (const cb of subs) {
      try { cb(event); } catch (error) {
        // 한 구독자가 사건 흐름을 끊지 않는다 — 대신 미도착을 기록한다(조용한 유실 금지).
        try { onDeliveryFailure(event, error); } catch { /* 관측 실패는 흐름을 끊지 않는다 */ }
      }
    }
  };

  const suppressed = new Set<string>();
  const unsubscribeStore = store.subscribe((event) => {
    if (event.type !== 'state' || (event.toState !== 'done' && event.toState !== 'failed') ||
        event.fromState === 'done' || event.fromState === 'failed' ||
        ownedIds.has(event.workerId) || suppressed.has(event.workerId)) return;
    const row = store.getWorker(event.workerId);
    if (row) emit(event.workerId, sourceKindForRow(row), event.toState, null);
  });

  return {
    register(worker) {
      if (!worker || typeof worker.id !== 'string' || !worker.id) throw new Error('worker id is required');
      if (!isWorkerSourceKind(worker.kind)) throw new Error(`worker kind must be one of ${WORKER_SOURCE_KINDS.join('|')}`);
      if (store.getWorker(worker.id)) throw new Error(`worker ${worker.id} is already registered`);
      if (worker.host && autoRegisterHosts && !store.getHost(worker.host)) {
        store.upsertHost({ name: worker.host });
      }
      store.registerWorker({
        id: worker.id,
        kind: mapSourceKindToNexus(worker.kind),
        goal: worker.title,
        host: worker.host ?? undefined,
        ...(worker.owner ? { owner: worker.owner } : {}),
        ...(worker.role ? { role: worker.role } : {}),
        ...(worker.bindings ? { bindings: worker.bindings } : {}),
        ...(worker.capabilities ? { capabilities: worker.capabilities } : {}),
        isolation: worker.kind === 'cli' ? JSON.stringify({ ...worker.place, sourceKind: 'cli' }) : encodePlace(worker.place),
        paneId: worker.kind === 'eln' || worker.kind === 'cli' ? worker.id : undefined,
      });
      ownedIds.add(worker.id);
      if (worker.state !== 'working') {
        store.setActualState(worker.id, worker.state);
      }
      stopHandles.set(worker.id, (reason) => worker.stop(reason));
      const sub = worker.onCompletion((outcome, reason) => {
        const terminalState: WorkerState = outcome === 'done' ? 'done' : 'failed';
        try {
          if (store.getWorker(worker.id)) {
            store.setActualState(worker.id, terminalState);
          }
        } catch {
          // If the backing store is closed/unavailable during late callback, still deliver the event.
        }
        emit(worker.id, worker.kind, outcome, reason);
      });
      completionDisposers.set(worker.id, () => sub.dispose());
    },

    attachExisting(worker) {
      if (!store.getWorker(worker.id)) throw new Error(`worker ${worker.id} is not registered`);
      if (stopHandles.has(worker.id)) return;
      stopHandles.set(worker.id, (reason) => worker.stop(reason));
      const sub = worker.onCompletion(() => {
        stopHandles.delete(worker.id);
        completionDisposers.delete(worker.id);
      });
      completionDisposers.set(worker.id, () => sub.dispose());
    },

    list() {
      // Read 100% from Nexus WorkerRegistryStore (zero shadow state; throws on read failure).
      return store.listWorkers().map(projectRow);
    },

    owns(id) {
      return stopHandles.has(id);
    },

    stop(id, reason) {
      const row = store.getWorker(id);
      if (!row) return false;
      const stopFn = stopHandles.get(id);
      if (!stopFn || row.actualState === 'done' || row.actualState === 'failed') return false;
      suppressed.add(id);
      try {
        if (stopFn) stopFn(reason);
        store.setActualState(id, 'failed');
      } finally {
        suppressed.delete(id);
      }
      emit(id, sourceKindForRow(row), 'stopped', reason ?? null);
      return true;
    },

    updateState(id, state) {
      return store.setActualState(id, state) !== undefined;
    },

    watchEvents(sinceSeq = 0) {
      return store.eventsSince(sinceSeq);
    },

    recordInput(id, detail, eventId) {
      const row = store.getWorker(id);
      if (!row) return false;
      store.appendEvent({ workerId: id, type: 'steer', paneId: row.paneId, eventId: eventId ?? null, detail });
      return true;
    },

    badgeFor(id) {
      const row = store.getWorker(id);
      return row ? workerStateBadge(row.actualState) : null;
    },

    onCompletion(cb) {
      subs.add(cb);
      return { dispose: () => { subs.delete(cb); } };
    },

    size() {
      return store.listWorkers().length;
    },

    dispose() {
      unsubscribeStore();
      for (const disposeSub of completionDisposers.values()) {
        try { disposeSub(); } catch { /* ignore */ }
      }
      completionDisposers.clear();
      stopHandles.clear();
      subs.clear();
      if (ownsStore) {
        for (const id of ownedIds) {
          try { store.deleteWorker(id); } catch { /* ignore */ }
        }
      }
      ownedIds.clear();
    },
  };
}
