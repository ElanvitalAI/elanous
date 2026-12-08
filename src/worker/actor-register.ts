import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { recordWorldEvents, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import type { WorldSweepEvent } from '../resource-ledger/world-ledger-events.js';
import { registerWorldActorQuietly } from '../resource-ledger/world-register.js';
import type { WorldKind } from '../resource-ledger/world-types.js';
import type { WorkerState } from './contract.js';

export interface ActorDecl {
  id: string;
  kind: WorldKind;
  host: string;
  owner?: string;
  purpose: string;
  placement?: 'local' | 'remote' | 'spot' | 'pod';
  capabilities?: { shell?: string; model?: string; loginProvider?: string; account?: string };
}

const policyFile = new URL('../../graphs/policies/actor-contract.yaml', import.meta.url);
const maxTimerMs = 2 ** 31 - 1; // not-policy: maximum Node timer delay

export function loadActorContractPolicy() {
  const policy = parse(readFileSync(policyFile, 'utf8'));
  const duration = (key: string, unitMs: number) => {
    const value: unknown = policy?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid actor policy: ${key}`);
    return Math.min(Math.floor(maxTimerMs / unitMs), Math.max(1, Math.floor(value)));
  };
  const wake: unknown = policy?.wake;
  if (typeof wake !== 'string' || !wake.trim()) throw new Error('Invalid actor policy: wake');
  const stallAfterMin = duration('stall_after_min', 60_000);
  // A live actor that keeps reporting the same state still refreshes its heartbeat well inside the stall window (#43722).
  const refreshMin = Math.min(duration('heartbeat_refresh_min', 60_000), Math.max(1, Math.floor(stallAfterMin / 2)));
  return { stallAfterMin, gapMs: duration('min_heartbeat_gap_sec', 1000) * 1000, refreshMs: refreshMin * 60_000, wake };
}

interface ActiveActor {
  kind: WorldKind;
  path: string;
  gapMs: number;
  refreshMs: number;
  maxRetryMs: number;
  lastWrite: number;
  state?: WorkerState;
  releasing?: boolean;
  pending?: { state: WorkerState; by: string };
  timer?: ReturnType<typeof setTimeout>;
}

const active = new Map<string, ActiveActor>();

function quietly(id: string, operation: string, write: () => boolean | void): boolean {
  try {
    return write() !== false;
  } catch (error) {
    debug.log('world-registry', 'actor-write-failed', {
      id, operation, error: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
    return false;
  }
}

function beat(id: string, at: string, by: string): WorldSweepEvent {
  return { event: 'world-sweep', at, by, scope: by, ok: true, appeared: [], gone: [], beats: { [id]: at }, counts: {} };
}

/** Calls perform quiet local ledger I/O. Interactive callers defer them until after their reply. */
export function registerActorQuietly(decl: ActorDecl, by: string): boolean {
  return quietly(decl.id, 'register', () => {
    const { id, kind, host, owner, purpose, placement, capabilities } = decl;
    const { stallAfterMin, gapMs, refreshMs, wake } = loadActorContractPolicy();
    const path = resourceLedgerPath();
    const now = new Date();
    if (!registerWorldActorQuietly({
      id, kind, host, owner, purpose, wake, slaMin: stallAfterMin, declaredState: 'live',
      heartbeatSource: by, meta: { placement: placement ?? null, capabilities: capabilities ?? {}, state: null },
    }, by, { path, now })) return false;

    clearTimeout(active.get(id)?.timer);
    const actor = { kind, path, gapMs, refreshMs, maxRetryMs: Math.max(gapMs, stallAfterMin * 60_000), lastWrite: performance.now() };
    active.set(id, actor);
    quietly(id, 'initial-heartbeat', () => recordWorldEvents([beat(id, now.toISOString(), by)], path));
  });
}

/** Keep a write pending through outages. Registering again cancels the old lifecycle's timer. */
function writeWithRetry(actor: ActiveActor, write: () => boolean, waitMs = 0): void {
  const attempt = (retryMs: number) => {
    actor.timer = undefined;
    if (!write()) {
      const nextRetryMs = Math.min(retryMs * 2, actor.maxRetryMs);
      actor.timer = setTimeout(() => attempt(nextRetryMs), retryMs).unref();
    }
  };
  if (waitMs <= 0) attempt(actor.gapMs);
  else actor.timer = setTimeout(() => attempt(actor.gapMs), Math.ceil(waitMs)).unref();
}

export function releaseActorQuietly(id: string, by: string): void {
  const actor = active.get(id);
  if (!actor || actor.releasing) return;
  clearTimeout(actor.timer);
  actor.releasing = true;
  actor.pending = undefined;
  writeWithRetry(actor, () => quietly(id, 'release', () => {
    recordWorldEvents([{
      event: 'world-actor', at: new Date().toISOString(), by,
      actor: { id, kind: actor.kind, mode: 'owner', declaredState: 'off' },
    }], actor.path);
    active.delete(id);
    debug.log('world-registry', 'actor-released', { id, by });
  }));
}

export function actorStateQuietly(id: string, state: WorkerState, by: string): void {
  const actor = active.get(id);
  if (!actor || actor.releasing) return;
  actor.pending = { state, by };
  // Same state: coalesced away until the refresh interval passes, then written as a fresh heartbeat (never starved).
  const due = (pending: { state: WorkerState }) => pending.state !== actor.state || performance.now() - actor.lastWrite >= actor.refreshMs;
  if (actor.timer || !due(actor.pending)) return;

  const remaining = actor.gapMs - (performance.now() - actor.lastWrite);
  writeWithRetry(actor, () => {
    const pending = actor.pending;
    if (!pending || !due(pending)) return true;
    return quietly(id, 'state', () => {
      const at = new Date().toISOString();
      recordWorldEvents([{
        event: 'world-actor', at, by: pending.by,
        actor: {
          id, kind: actor.kind, mode: 'owner', heartbeatSource: pending.by, meta: { state: pending.state },
        },
      }, beat(id, at, pending.by)], actor.path);
      actor.state = pending.state;
      actor.lastWrite = performance.now();
      debug.log('world-registry', 'actor-heartbeat', { id, ...pending });
    });
  }, remaining);
}
