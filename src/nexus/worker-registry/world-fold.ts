// ACTOR-EVENT-LOG-ONE — fold canonical worker_watch events into world-ledger rows (no second bus).
import { foldWorld, type WorldView } from '../../resource-ledger/world-registry.js';
import type { WorldActorEvent, WorldActorFields } from '../../resource-ledger/world-ledger-events.js';
import type { WorldKind } from '../../resource-ledger/world-types.js';
import type { WorkerKind, WorkerRow, WorkerWatchEvent } from './types.js';

export type WorkerWatchActorMeta = Pick<WorkerRow, 'kind' | 'host' | 'owner' | 'goal' | 'command' | 'paneId'>;

const WORKER_KIND_TO_WORLD_KIND: Record<WorkerKind, WorldKind> = {
  'pane-agent': 'pane',
  shell: 'process',
  script: 'process',
  cli: 'process',
  'inline-agent': 'run',
  elan: 'run',
  browser: 'run',
};

export function workerKindToWorldKind(kind: WorkerKind): WorldKind {
  return WORKER_KIND_TO_WORLD_KIND[kind];
}

function actorKindForEvent(event: WorkerWatchEvent, worker?: WorkerWatchActorMeta): WorldKind {
  if (worker) return workerKindToWorldKind(worker.kind);
  if (event.paneId || event.workerId.startsWith('pane:')) return 'pane';
  return 'run';
}

function baseFields(event: WorkerWatchEvent, worker?: WorkerWatchActorMeta): Pick<WorldActorFields, 'id' | 'kind' | 'mode' | 'registered' | 'heartbeatSource'> & Partial<WorldActorFields> {
  return {
    id: event.workerId,
    kind: actorKindForEvent(event, worker),
    mode: 'owner',
    registered: true,
    heartbeatSource: 'worker_watch',
    ...(worker?.host ? { host: worker.host } : {}),
    ...(worker?.owner ? { owner: worker.owner } : {}),
  };
}

/** Pure: project worker_watch events into world-actor ledger events (1 watch event -> 0 or 1 world-actor event). */
export function workerWatchToWorldEvents(
  events: readonly WorkerWatchEvent[],
  workers: ReadonlyMap<string, WorkerWatchActorMeta> = new Map(),
): WorldActorEvent[] {
  const out: WorldActorEvent[] = [];
  for (const event of events) {
    if (event.type === 'host-upserted' || event.type === 'host-revoked') continue;
    const worker = workers.get(event.workerId);
    const by = worker?.owner ?? 'worker_watch';
    const base = baseFields(event, worker);
    if (event.type === 'registered') {
      out.push({
        event: 'world-actor',
        at: event.at,
        by,
        actor: {
          ...base,
          declaredState: 'live',
          purpose: worker?.goal ?? worker?.command ?? event.workerId,
          meta: {
            workerId: event.workerId,
            state: 'working',
            ...(event.paneId ? { paneId: event.paneId } : {}),
          },
        },
      });
      continue;
    }
    if (event.type === 'stopped') {
      out.push({
        event: 'world-actor',
        at: event.at,
        by,
        actor: {
          ...base,
          declaredState: 'off',
          meta: {
            workerId: event.workerId,
            state: event.toState ?? 'done',
            ...(event.paneId ? { paneId: event.paneId } : {}),
          },
        },
      });
      continue;
    }
    const terminal = event.toState === 'done' || event.toState === 'failed';
    out.push({
      event: 'world-actor',
      at: event.at,
      by,
      actor: {
        ...base,
        declaredState: terminal ? 'off' : 'live',
        meta: {
          workerId: event.workerId,
          lastEvent: event.type,
          ...(event.toState ? { state: event.toState } : {}),
          ...(event.paneId ? { paneId: event.paneId } : {}),
          ...(event.detail != null ? { detail: event.detail } : {}),
        },
      },
    });
  }
  return out;
}

/** Pure: fold worker_watch events into the canonical world-ledger view. */
export function foldWorkerWatch(
  events: readonly WorkerWatchEvent[],
  now: Date,
  workers: ReadonlyMap<string, WorkerWatchActorMeta> = new Map(),
): WorldView {
  return foldWorld(workerWatchToWorldEvents(events, workers), now);
}
