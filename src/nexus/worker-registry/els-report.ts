// NEXUS · els 보고 경로 및 작업자 프레임 소비자 (WORKER-UNIFY-E2E-ONE-REGISTRY).
//
// els 가 pane 생성·상태 변화를 nexus /v1/workers (WorkerRegistryStore) 에 보고하는 단일 진입점.
// 인가·감사·비밀 가림: 이 모듈이 els → 원장 쓰기의 유일 진입점 구실을 하며,
// 비밀(creds)은 원장에 평문으로 넣지 않는다.

import { parseEventFrame, type AgentEvent } from '../../agent-events/protocol.js';
import type { MessageEnvelope } from '../../worker/contract.js';
import { routeWorkerRegistry } from './api.js';
import type { WorkerRegistryStore } from './store.js';
import type { WorkerKind, WorkerState, WorkerWatchEvent } from './types.js';

export interface ElsPaneSpawnReport {
  /** els pane id — 정체성 사슬의 뿌리. */
  readonly paneId: string;
  readonly eventId: string | null;
  readonly kind: WorkerKind;
  readonly goal: string | null;
  readonly host: string | null;
  readonly owner: string | null;
  /** ELS-WORKER-LEDGER-LIVE: the parent worker id (a child pane opened by another pane's agent) — absent = no parent. */
  readonly parent?: string | null;
  /** ELS-WORKER-LEDGER-LIVE: the els pane that opened this one (server-set) — the live reporter turns it into `parent`. */
  readonly parentPane?: string | null;
}

export interface ElsStateChangeReport {
  readonly paneId: string;
  readonly eventId: string | null;
  /** OP 09:4x 어휘 밖이면 거절 — 좌석이 어휘를 맞춘다. */
  readonly state: string;
}

/** els core → nexus worker registry 보고 앞면. */
export interface ElsWorkerRegistryReporter {
  reportSpawn(report: ElsPaneSpawnReport): string;
  reportState(report: ElsStateChangeReport): string | null;
}

export interface WorkerBadgeProjection {
  readonly state: WorkerState;
  readonly stalled: boolean;
  readonly needsApproval: boolean;
  readonly label: string;
}

const BADGE_GLYPHS: Readonly<Record<WorkerState, string>> = {
  'working': '▶',
  'idle': '·',
  'needs-approval': '?',
  'done': '✓',
  'failed': '✗',
  'stalled': '⏸',
};

/** WORKER-CONTRACT §2 상태를 els 탭·하이브리드 자리 배지로 투영한다. */
export function workerStateBadge(state: WorkerState): WorkerBadgeProjection {
  return {
    state,
    stalled: state === 'stalled',
    needsApproval: state === 'needs-approval',
    label: `[${BADGE_GLYPHS[state]} ${state}]`,
  };
}

/** 와이어 v1 AgentEvent 를 WORKER-CONTRACT §2 6상태로 사상한다. 상태 변화가 없는 사건은 null. */
export function mapAgentEventToWorkerState(event: AgentEvent): WorkerState | null {
  if (event.kind === 'turn') {
    if (event.phase === 'start') return 'working';
    return event.phase === 'end' ? 'idle' : 'failed';
  }
  if (event.kind === 'state') {
    switch (event.state) {
      case 'working': return 'working';
      case 'idle': return 'idle';
      case 'blocked':
      case 'waiting-input':
        return 'needs-approval';
      case 'done':
        return 'done';
      case 'exited':
        return event.reason === 'PROVIDER_ERROR' ? 'failed' : 'done';
      default:
        return null;
    }
  }
  return null;
}

export function reportWorkerSpawned(store: WorkerRegistryStore, report: ElsPaneSpawnReport): string {
  const id = `worker-${report.paneId}`;
  store.registerWorker({
    id,
    kind: report.kind,
    goal: report.goal ?? undefined,
    host: report.host ?? undefined,
    owner: report.owner ?? undefined,
    ...(report.parent ? { parent: report.parent } : {}),
    paneId: report.paneId,
    eventId: report.eventId ?? undefined,
  });
  return id;
}

export function reportWorkerStateChange(store: WorkerRegistryStore, report: ElsStateChangeReport): string | null {
  return store.applyLegacyPaneState(report.paneId, report.eventId, report.state);
}

/** Store 직접 바인딩 els-report 보고자. */
export function createStoreElsWorkerReporter(store: WorkerRegistryStore): ElsWorkerRegistryReporter {
  return {
    reportSpawn: (report) => reportWorkerSpawned(store, report),
    reportState: (report) => reportWorkerStateChange(store, report),
  };
}

/** Nexus /v1/workers 라우터 경유 보고자 (HQ control + owner 신원 결속). */
export function createRouteElsWorkerReporter(
  store: WorkerRegistryStore,
  auth: { readonly identity: string; readonly ownerIdentity: string },
): ElsWorkerRegistryReporter {
  return {
    reportSpawn: (report) => {
      const id = `worker-${report.paneId}`;
      const res = routeWorkerRegistry(store, {
        method: 'POST',
        path: '/v1/workers',
        identity: auth.identity,
        ownerIdentity: auth.ownerIdentity,
        body: {
          id,
          kind: report.kind,
          goal: report.goal ?? undefined,
          host: report.host ?? undefined,
          owner: report.owner ?? auth.ownerIdentity,
          paneId: report.paneId,
          eventId: report.eventId ?? undefined,
        },
      });
      if (res.status !== 200) {
        throw new Error(`nexus /v1/workers register failed (${res.status}): ${JSON.stringify(res.body)}`);
      }
      return id;
    },
    reportState: (report) => reportWorkerStateChange(store, report),
  };
}

export interface FrameConsumeResult {
  readonly accepted: boolean;
  readonly workerId: string | null;
  readonly state: WorkerState | null;
  readonly reason?: string;
}

export type EnvelopeBinding = 'msg-store' | 'els-control' | 'http';

export interface EnvelopeDeliveryResult {
  readonly ok: boolean;
  readonly binding: EnvelopeBinding;
  readonly deduped: boolean;
  readonly canonicalId: string;
  readonly watchEvent: WorkerWatchEvent | null;
  readonly reason?: string;
}

export interface WorkerFrameConsumerOpts {
  readonly stallAfterMs?: number;
  readonly now?: () => number;
  readonly owner?: string | null;
  readonly host?: string | null;
}

interface PaneCursor {
  sid: string;
  seq: number;
  retiredSids: Set<string>;
  lastEventAtMs: number;
  workerId: string;
}

/** Production wire v1 frame consumer backed by WorkerRegistryStore.
 *  Handles auto-registration, monotonic (sid, seq) reorder/duplicate guarding,
 *  terminal-state immutability, burst output recording, stall sweeping, hybrid badges,
 *  and equal-semantics envelope delivery across bindings. */
export function createWorkerFrameConsumer(
  store: WorkerRegistryStore,
  opts: WorkerFrameConsumerOpts = {},
) {
  const now = opts.now ?? (() => Date.now());
  const stallAfterMs = opts.stallAfterMs ?? 5 * 60 * 1000;
  const cursors = new Map<string, PaneCursor>();
  const seenDedupeKeys = new Map<string, string>();

  const findOrRegister = (
    paneId: string,
    kind: WorkerKind,
    eventId: string,
    atMs: number,
    sid: string,
    seq: number,
  ): PaneCursor => {
    const existing = cursors.get(paneId);
    if (existing) return existing;
    const workerId = reportWorkerSpawned(store, {
      paneId,
      eventId,
      kind,
      goal: paneId,
      host: opts.host ?? null,
      owner: opts.owner ?? null,
    });
    const cursor: PaneCursor = {
      sid,
      seq,
      retiredSids: new Set(),
      lastEventAtMs: atMs,
      workerId,
    };
    cursors.set(paneId, cursor);
    return cursor;
  };

  return {
    consume(rawFrame: unknown, kind: WorkerKind = 'pane-agent'): FrameConsumeResult {
      const parsed = parseEventFrame(rawFrame);
      if (!parsed.ok) {
        return { accepted: false, workerId: null, state: null, reason: parsed.reason };
      }
      const frame = parsed.frame;
      const paneId = frame.pane ?? frame.ws;
      const eventId = `${frame.sid}:${frame.seq}`;
      const existing = cursors.get(paneId);

      if (existing) {
        if (frame.sid === existing.sid && frame.seq <= existing.seq) {
          const row = store.getWorker(existing.workerId);
          return { accepted: false, workerId: existing.workerId, state: row?.actualState ?? null, reason: 'duplicate-or-late-seq' };
        }
        if (frame.sid !== existing.sid && existing.retiredSids.has(frame.sid)) {
          const row = store.getWorker(existing.workerId);
          return { accepted: false, workerId: existing.workerId, state: row?.actualState ?? null, reason: 'stale-sid' };
        }
        const currentRow = store.getWorker(existing.workerId);
        const sameSender = frame.sid === existing.sid;
        if (sameSender && (currentRow?.actualState === 'done' || currentRow?.actualState === 'failed')) {
          return { accepted: false, workerId: existing.workerId, state: currentRow.actualState, reason: 'already-terminal' };
        }
        if (!sameSender) {
          existing.retiredSids.add(existing.sid);
          existing.sid = frame.sid;
        }
        existing.seq = frame.seq;
        existing.lastEventAtMs = frame.at;
      }

      const cursor = existing ?? findOrRegister(paneId, kind, eventId, frame.at, frame.sid, frame.seq);
      const nextState = mapAgentEventToWorkerState(frame.event);
      if (nextState) {
        reportWorkerStateChange(store, { paneId, eventId, state: nextState });
      } else {
        store.appendEvent({
          workerId: cursor.workerId,
          type: 'output',
          paneId,
          eventId,
        });
      }
      const updated = store.getWorker(cursor.workerId);
      return {
        accepted: true,
        workerId: cursor.workerId,
        state: updated?.actualState ?? null,
      };
    },

    /** Sweep silent working workers past stallAfterMs into 'stalled' in WorkerRegistryStore. */
    sweepStalls(nowMs: number = now()): string[] {
      const stalledIds: string[] = [];
      for (const [paneId, cursor] of cursors.entries()) {
        const row = store.getWorker(cursor.workerId);
        if (!row || row.actualState !== 'working') continue;
        if (nowMs - cursor.lastEventAtMs > stallAfterMs) {
          reportWorkerStateChange(store, { paneId, eventId: `stall:${nowMs}`, state: 'stalled' });
          stalledIds.push(cursor.workerId);
        }
      }
      return stalledIds;
    },

    /** Project hybrid seat badge directly from WorkerRegistryStore (zero shadow state). */
    badgeFor(paneId: string): WorkerBadgeProjection | null {
      const row = store.listWorkers().find((w) => w.paneId === paneId || w.id === paneId || w.id === `worker-${paneId}`);
      return row ? workerStateBadge(row.actualState) : null;
    },

    /** Deliver one MessageEnvelope across msg-store / els-control / http bindings with equal semantics. */
    deliverEnvelope(binding: EnvelopeBinding, envelope: MessageEnvelope): EnvelopeDeliveryResult {
      if (!envelope.id || !envelope.from || !envelope.to || !envelope.body) {
        return { ok: false, binding, deduped: false, canonicalId: envelope.id ?? '', watchEvent: null, reason: 'invalid-envelope' };
      }
      if (envelope.dedupeKey) {
        const prior = seenDedupeKeys.get(envelope.dedupeKey);
        if (prior) {
          return { ok: true, binding, deduped: true, canonicalId: prior, watchEvent: null };
        }
        seenDedupeKeys.set(envelope.dedupeKey, envelope.id);
      }
      const watchEvent = store.appendEvent({
        workerId: envelope.to,
        type: envelope.kind === 'control' ? 'steer' : 'output',
        eventId: `${binding}:${envelope.id}`,
      });
      return {
        ok: true,
        binding,
        deduped: false,
        canonicalId: envelope.id,
        watchEvent,
      };
    },
  };
}
