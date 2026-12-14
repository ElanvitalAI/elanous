// ONE-STOP-DOOR (WORKER-UNIFY §2-7 · after STOP-DOOR-ONE judgeStop) — the four stop doors (AgentStop · TUI task-stop ·
// ShellKill · stopDetachedShellCapsule) share ONE id space, ONE request shape and ONE ledger row.
//
//   id space   `<kind>:<native id>` — agent:<taskId> · task:<taskId> · shell:<sh-…> · capsule:<shell-b36-n>.
//              A bare id is read by its native shape (sh-… = shell · shell-<b36>-<n> = capsule · else agent).
//   request    { who, target, reason } — who = the surface ⊕ the principal (`tui:<session>` · `els:<pane>` ·
//              `telegram:<chat>` · `agent-tool:<session>` …); target = the id above; reason = why (free text).
//   ledger     one JSONL row per request (stop-ledger.jsonl in the instance data dir): who · target · reason · the
//              judge's outcome (stopped · alreadyEnded · refused · failed). Append-only, fail-open.
//
// Three faces —
//  · 관측: the ledger row (and debug `stop.request`) — «who stopped what, why, and did it stop» in one place.
//  · 판단 근거: judgeStop (stop-door.ts) — ownership and terminal state, unchanged.
//  · 수복과 인계: an unknown / foreign / finished target is an answer (refused · alreadyEnded), never a throw.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { StopOutcome, StopTargetKind } from './stop-door.js';

export const STOP_TARGET_KINDS: readonly StopTargetKind[] = ['agent', 'task', 'shell', 'capsule', 'worker'];

export interface StopTarget {
  readonly kind: StopTargetKind;
  /** The door's own id (no kind prefix). */
  readonly id: string;
  /** The one-space id: `<kind>:<id>`. */
  readonly target: string;
}

export interface StopRequest {
  /** Surface ⊕ principal that asks: `tui:<session>` · `els:<pane>` · `telegram:<chat>` · `agent-tool:<session>` … */
  readonly who: string;
  /** One-space id (`<kind>:<id>`) or a bare native id. */
  readonly target: string;
  readonly reason: string;
  /** Session to compare with the target's owner (judgeStop). Absent = the door's own default. */
  readonly requester?: string;
}

export interface StopLedgerRow {
  readonly at: string;
  readonly who: string;
  readonly target: string;
  readonly kind: StopTargetKind;
  readonly reason: string;
  readonly stopped: boolean;
  readonly alreadyEnded: boolean;
  readonly refused?: StopOutcome['refused'];
  readonly failed?: StopOutcome['failed'];
}

/** `<kind>:<id>` for a door's native id. */
export function stopTargetId(kind: StopTargetKind, id: string): string {
  return `${kind}:${id}`;
}

/** Read a target in the one id space. A bare id is classified by its native shape. Empty → null. */
export function parseStopTarget(raw: string): StopTarget | null {
  const value = raw.trim();
  if (!value) return null;
  const colon = value.indexOf(':');
  if (colon > 0) {
    const kind = value.slice(0, colon) as StopTargetKind;
    if ((STOP_TARGET_KINDS as readonly string[]).includes(kind)) {
      const id = value.slice(colon + 1);
      return id ? { kind, id, target: stopTargetId(kind, id) } : null;
    }
  }
  const kind: StopTargetKind = /^shell-[0-9a-z]+-\d+$/.test(value) ? 'capsule' : /^sh-[0-9a-z]+$/i.test(value) ? 'shell' : 'agent';
  return { kind, id: value, target: stopTargetId(kind, value) };
}

/** The ledger file: the instance data dir, or `ELANOUS_STOP_LEDGER` (a sim universe keeps its rows to itself). */
export function stopLedgerPath(instanceRoot?: string): string {
  const override = instanceRoot === undefined ? process.env.ELANOUS_STOP_LEDGER?.trim() : undefined;
  if (override) return override;
  return join(instanceRoot ?? effectiveInstanceRoot(), 'data', 'stop-ledger.jsonl');
}

/** One ledger row for one stop request (every door calls this with its own verdict). Fail-open. */
export function recordStop(
  req: Pick<StopRequest, 'who' | 'reason'> & { readonly target: StopTarget },
  outcome: Pick<StopOutcome, 'stopped' | 'alreadyEnded' | 'refused' | 'failed'>,
  opts: { readonly path?: string; readonly now?: () => Date } = {},
): StopLedgerRow {
  const row: StopLedgerRow = {
    at: (opts.now?.() ?? new Date()).toISOString(),
    who: req.who || 'unknown',
    target: req.target.target,
    kind: req.target.kind,
    reason: (req.reason || 'unspecified').replace(/\s+/g, ' ').slice(0, 240),
    stopped: outcome.stopped,
    alreadyEnded: outcome.alreadyEnded,
    ...(outcome.refused ? { refused: outcome.refused } : {}),
    ...(outcome.failed ? { failed: outcome.failed } : {}),
  };
  try {
    const path = opts.path ?? stopLedgerPath();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    try { debug.log('stop.request', 'recorded', { ...row }); } catch { /* fail-open */ }
  } catch (error) {
    try { debug.log('stop.request', 'ledger-write-failed', { ...row, error: String(error).slice(0, 160) }, { level: 'warn' }); } catch { /* fail-open */ }
  }
  return row;
}

/** A door: stop one native id for one requester, answering the judge's shape. */
export type StopDoor = (id: string, req: StopRequest) => StopOutcome | Promise<StopOutcome>;

export interface StopRequestResult {
  readonly target: StopTarget | null;
  readonly outcome: StopOutcome;
  readonly row: StopLedgerRow;
}

/**
 * The one entry for a surface that is not itself a door (els · Telegram · CLI): route `{who, target, reason}` by the
 * id space to the door of that kind, and record the ledger row. `doors` defaults to the production doors.
 */
export async function requestStop(
  req: StopRequest,
  doors?: Partial<Record<StopTargetKind, StopDoor>>,
  opts: { readonly ledgerPath?: string; readonly now?: () => Date } = {},
): Promise<StopRequestResult> {
  const target = parseStopTarget(req.target);
  if (!target) {
    // A request without an id is still a request: it gets its row (target as given) and the missing-id answer.
    const outcome: StopOutcome = { kind: 'agent', id: '', stopped: false, alreadyEnded: false, refused: 'missing-id', reason: req.reason };
    const asGiven: StopTarget = { kind: 'agent', id: '', target: req.target.trim() || '(empty)' };
    const row = recordStop({ who: req.who, reason: req.reason, target: asGiven }, outcome, {
      ...(opts.ledgerPath ? { path: opts.ledgerPath } : {}), ...(opts.now ? { now: opts.now } : {}),
    });
    return { target: null, outcome, row };
  }
  const door = (doors ?? defaultStopDoors(opts.now))[target.kind];
  const outcome: StopOutcome = door
    ? await door(target.id, req)
    : { kind: target.kind, id: target.id, stopped: false, alreadyEnded: false, refused: 'not-found', reason: req.reason };
  const row = recordStop({ who: req.who, reason: req.reason, target }, outcome, {
    ...(opts.ledgerPath ? { path: opts.ledgerPath } : {}), ...(opts.now ? { now: opts.now } : {}),
  });
  return { target, outcome, row };
}

/** The production doors, loaded lazily (no import cost for a module that only parses ids). */
export function defaultStopDoors(now: () => Date = () => new Date()): Record<StopTargetKind, StopDoor> {
  const agentDoor: StopDoor = async (id, req) => {
    const { dispatchAgentStop } = await import('./agent-stop-tool.js');
    const result = await dispatchAgentStop({ taskId: id, reason: req.reason }, { ...(req.requester ? { requester: req.requester } : {}), ledger: false });
    return result.stop ?? { kind: 'agent', id, stopped: false, alreadyEnded: false, refused: 'not-found' };
  };
  return {
    agent: agentDoor,
    task: agentDoor,
    shell: async (id, req) => {
      const [{ dispatchShellKill }, { getShellRegistry }] = await Promise.all([
        import('../skills/tools/shell-runner.js'), import('../shell-runner/registry.js')]);
      const result = await dispatchShellKill({ id }, getShellRegistry(), req.requester, { ledger: false });
      return result.stop ?? { kind: 'shell', id, stopped: false, alreadyEnded: false, refused: 'not-found' };
    },
    capsule: async (id, req) => {
      const { stopDetachedShellCapsuleOutcome } = await import('../turn-capsule/shell-capsule.js');
      return stopDetachedShellCapsuleOutcome(id, req.requester, { ledger: false });
    },
    // A registry worker is stopped by the process holding its live handle (worker/stall-door.ts). Here: this process's agent
    // bridge — its subagents — and the unified registry it was built with (shell · CLI tab · child harness stop handles). The one
    // `workerStopDoor` reads the row: an ended row answers alreadyEnded, a foreign owner not-owner, a row no holder here has not-owner.
    worker: async (id, req) => {
      const [{ getActiveAgentWorkerBridge, bridgeHolder, registryHolder, openSharedWorkerStore }, { workerStopDoor, processWorkerHolders, loadStallDoorPolicy }] = await Promise.all([
        import('../nexus/worker-registry/agent-worker.js'), import('../worker/stall-door.js')]);
      // Holders of this process: what it registered (els serve's own registry …) ⊕ the active agent bridge (its subagents and the
      // registry it was built with). The row is read from the first of their stores that has it, else the shared store:
      // ended → alreadyEnded · a live row no holder here owns → not-owner + pending remote stop · none → not-found.
      const bridge = getActiveAgentWorkerBridge();
      const registered = processWorkerHolders();
      const bridgeRegistry = bridge?.heldRegistry() ?? null;
      const holders = [...registered.map((r) => r.holder), ...(bridgeRegistry ? [registryHolder(bridgeRegistry)] : []), ...(bridge ? [bridgeHolder(bridge)] : [])];
      const stores = [...(bridge ? [bridge.store] : []), ...registered.map((r) => r.store)];
      type StoreWithQueue = (typeof stores)[number] & Partial<Pick<WorkerRegistryStore, 'enqueueRemoteStop'>>;
      const tryForeignStop = async (store: StoreWithQueue): Promise<StopOutcome> => {
        try {
          const verdict = await workerStopDoor(holders, store)(id, req);
          if (verdict.stopped || verdict.alreadyEnded || verdict.refused !== 'not-owner' || holders.some((h) => h.owns(id))) {
            return verdict;
          }
          const row = store.getWorker(id);
          // Respect session ownership: a `not-owner` refusal from `req.requester !== row.owner` must never bypass into remote stop.
          const requesterAllowed = !row?.owner || (req.requester !== undefined && req.requester === row.owner);
          if (!requesterAllowed) return verdict;
          const queued = typeof store.enqueueRemoteStop === 'function' ? store.enqueueRemoteStop(id, req.who, req.reason) : null;
          if (queued?.state !== 'pending') return verdict;
          // The owner drains the queue on its policy sweep. Retries share the original request's deadline.
          const policy = loadStallDoorPolicy();
          if (policy && now().getTime() >= Date.parse(queued.createdAt) + policy.sweepEverySec * 1000) {
            return { ...verdict, refused: 'timeout' };
          }
          return { ...verdict, reason: 'pending' };
        } catch (error) {
          try { debug.log('stop.request', 'remote-stop-store-failed', { id, error: String(error).slice(0, 160) }, { level: 'warn' }); } catch { /* fail-open */ }
          return { kind: 'worker', id, stopped: false, alreadyEnded: false, refused: 'not-owner', ...(req.reason ? { reason: req.reason } : {}) };
        }
      };
      const local = stores.find((store) => { try { return store.getWorker(id); } catch { return undefined; } });
      if (local) return tryForeignStop(local);
      const shared = openSharedWorkerStore();
      if (!shared) return stores[0] ? tryForeignStop(stores[0]) : { kind: 'worker', id, stopped: false, alreadyEnded: false, refused: 'not-found', ...(req.reason ? { reason: req.reason } : {}) };
      try { return await tryForeignStop(shared); } finally { try { shared.close(); } catch { /* closed */ } }
    },
  };
}
