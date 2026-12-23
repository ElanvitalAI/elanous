// HARNESS-AS-WORKER (0.4.4 P1 · WORKER-UNIFY §6-7) — child harness (`goal-loop`, `run-detached`),
// graph runs, and loop-agent `graph-call` actions register as `pane-agent` workers in WorkerRegistryStore
// + UnifiedWorkerRegistry, emit ONE shared `CapsuleDoneEvent` across TUI & Telegram surfaces, and stop
// through the ONE `stop` door.
import { runGoalLoop, type GoalLoopOptions, type GoalLoopResult } from '../core-turn/run-goal-loop.js';
import type { CoreTurnContext } from '../core-turn/types.js';
import { debug } from '../debug/log.js';
import type { UnifiedWorker, UnifiedWorkerRegistry, WorkerCompletionOutcome, WorkerState } from '../els/worker-registry.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { capsuleDoneFromGoalLoop, formatHarnessCompletionNotice } from './capsule-sources.js';
import type { CapsuleDoneEvent } from './contract.js';

export type HarnessWorkerKind = 'goal-loop' | 'run-detached' | 'graph-run' | 'graph-call';

export type HarnessWorkerRegistryPort = Pick<
  WorkerRegistryStore,
  'registerWorker' | 'setActualState' | 'appendEventForGeneration' | 'getWorker'
>;

export interface HarnessSurfaceDelivery {
  readonly surface: 'tui' | 'telegram';
  readonly event: CapsuleDoneEvent;
  readonly rendered: string;
}

export interface HarnessSurfaceBus {
  subscribe(surface: 'tui' | 'telegram', listener: (delivery: HarnessSurfaceDelivery) => void): { dispose(): void };
  publish(event: CapsuleDoneEvent): readonly HarnessSurfaceDelivery[];
  readonly deliveries: readonly HarnessSurfaceDelivery[];
}

/** Shared completion fan-out so TUI and Telegram receive the EXACT same `CapsuleDoneEvent`. */
export function createHarnessSurfaceBus(): HarnessSurfaceBus {
  const subs = new Map<'tui' | 'telegram', Set<(delivery: HarnessSurfaceDelivery) => void>>([
    ['tui', new Set()],
    ['telegram', new Set()],
  ]);
  const deliveries: HarnessSurfaceDelivery[] = [];
  return {
    subscribe(surface, listener) {
      subs.get(surface)!.add(listener);
      return { dispose: () => { subs.get(surface)!.delete(listener); } };
    },
    publish(event) {
      const batch: HarnessSurfaceDelivery[] = [];
      for (const surface of ['tui', 'telegram'] as const) {
        const delivery: HarnessSurfaceDelivery = {
          surface,
          event,
          rendered: formatHarnessCompletionNotice(event, surface),
        };
        deliveries.push(delivery);
        batch.push(delivery);
        for (const listener of subs.get(surface)!) {
          try { listener(delivery); } catch { /* isolate surface failure */ }
        }
      }
      return batch;
    },
    get deliveries() { return deliveries; },
  };
}

export interface SpawnHarnessWorkerOpts {
  readonly workerId: string;
  readonly kind: HarnessWorkerKind;
  readonly pid?: number;
  readonly goal: string;
  readonly sessionId: string;
  readonly label?: string;
  readonly owner?: string;
  readonly host?: string;
  readonly registry?: HarnessWorkerRegistryPort;
  readonly unifiedRegistry?: UnifiedWorkerRegistry;
  readonly surfaceBus?: HarnessSurfaceBus;
  readonly onCompletionEvent?: (event: CapsuleDoneEvent) => void;
  readonly onStop: (reason?: string) => void;
  readonly now?: () => number;
}

export interface HarnessWorkerHandle {
  readonly workerId: string;
  readonly kind: HarnessWorkerKind;
  readonly startedAt: number;
  readonly state: WorkerState;
  readonly stopped: boolean;
  readonly lastCompletion: CapsuleDoneEvent | null;
  markNeedsApproval(reason?: string): void;
  markWorking(): void;
  complete(event: CapsuleDoneEvent): void;
  stop(reason?: string): void;
}

/**
 * Single spawn entry point for child harnesses (`goal-loop`, `run-detached`) and graph runs (`graph-run`, `graph-call`).
 * Registers as `kind: 'pane-agent'` in `WorkerRegistryStore` and `kind: 'eln'` in `UnifiedWorkerRegistry`.
 */
export function spawnHarnessWorker(opts: SpawnHarnessWorkerOpts): HarnessWorkerHandle {
  const nowFn = opts.now ?? Date.now;
  const startedAt = nowFn();
  let state: WorkerState = 'working';
  let settled = false;
  let stopped = false;
  let lastCompletion: CapsuleDoneEvent | null = null;
  const unifiedListeners = new Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>();

  let generation: number | undefined;
  if (opts.registry) {
    const existing = opts.registry.getWorker(opts.workerId);
    generation = existing?.generation;
    if (!existing || opts.kind === 'run-detached') {
      const registered = opts.registry.registerWorker({
        id: opts.workerId,
        kind: 'pane-agent',
        goal: opts.goal,
        paneId: opts.workerId,
        ...(opts.owner ? { owner: opts.owner } : {}),
        ...(opts.host ? { host: opts.host } : {}),
        capabilities: { pid: opts.kind === 'run-detached' ? opts.pid : process.pid },
        bindings: ['pty', 'els-control'],
      });
      generation = registered.generation;
      if (existing && existing.actualState !== 'working') opts.registry.setActualState(opts.workerId, 'working', generation);
    }
  }

  const setState = (next: WorkerState): boolean => {
    if (opts.registry) {
      try {
        if (!opts.registry.setActualState(opts.workerId, next, generation)) return false;
      } catch { /* fail-soft */ }
    }
    state = next;
    return true;
  };

  const publishDone = (event: CapsuleDoneEvent, outcome: WorkerCompletionOutcome, reason: string | null): void => {
    if (settled) return;
    settled = true;
    lastCompletion = event;
    if (!setState(event.status === 'ok' ? 'done' : 'failed')) return;
    if (opts.registry) {
      try {
        if (generation !== undefined && !opts.registry.appendEventForGeneration({
          workerId: opts.workerId, generation, type: 'result', paneId: opts.workerId,
        })) return;
      } catch { /* fail-soft */ }
    }
    try { opts.surfaceBus?.publish(event); } catch { /* fail-soft */ }
    try { opts.onCompletionEvent?.(event); } catch { /* fail-soft */ }
    for (const cb of unifiedListeners) {
      try { cb(outcome, reason); } catch { /* isolate listener */ }
    }
    try {
      debug.log('harness.worker', 'completed', {
        workerId: opts.workerId,
        kind: opts.kind,
        capsuleId: event.capsuleId,
        status: event.status,
      });
    } catch { /* fail-soft */ }
  };

  const stopInternal = (reason?: string): void => {
    if (stopped) return;
    stopped = true;
    try { opts.onStop(reason); } catch { /* fail-soft */ }
    const endedAt = nowFn();
    const cancelEvent: CapsuleDoneEvent = {
      type: 'capsule-done',
      capsuleId: `${opts.kind}:${opts.workerId}`,
      kind: opts.kind === 'graph-run' || opts.kind === 'graph-call' ? 'graph' : 'harness',
      sessionId: opts.sessionId,
      startedAt: Math.min(startedAt, endedAt),
      endedAt,
      status: 'cancelled',
      summary: `${opts.label ?? opts.workerId} · cancelled${reason ? ` · ${reason}` : ''}`,
    };
    publishDone(cancelEvent, 'stopped', reason ?? null);
  };

  if (opts.unifiedRegistry) {
    const unifiedWorker: UnifiedWorker = {
      id: opts.workerId,
      kind: 'eln',
      title: opts.label ?? opts.goal.slice(0, 60),
      host: opts.host ?? null,
      place: { runtime: 'process', ...(opts.host ? { host: opts.host } : {}) },
      get state() { return state; },
      stop(reason?: string) {
        stopInternal(reason);
      },
      onCompletion(cb) {
        unifiedListeners.add(cb);
        return { dispose: () => { unifiedListeners.delete(cb); } };
      },
    };
    opts.unifiedRegistry.register(unifiedWorker);
  }

  return {
    workerId: opts.workerId,
    kind: opts.kind,
    startedAt,
    get state() { return state; },
    get stopped() { return stopped; },
    get lastCompletion() { return lastCompletion; },
    markNeedsApproval(reason?: string) {
      if (settled) return;
      setState('needs-approval');
      try { debug.log('harness.worker', 'needs-approval', { workerId: opts.workerId, reason: reason ?? null }); }
      catch { /* fail-soft */ }
    },
    markWorking() {
      if (settled) return;
      setState('working');
    },
    complete(event: CapsuleDoneEvent) {
      const outcome: WorkerCompletionOutcome = event.status === 'ok'
        ? 'done'
        : event.status === 'cancelled'
          ? 'stopped'
          : 'failed';
      publishDone(event, outcome, event.status === 'ok' ? null : event.summary);
    },
    stop(reason?: string) {
      stopInternal(reason);
    },
  };
}

export interface RunGoalLoopAsWorkerOpts {
  readonly workerId: string;
  readonly goal: string;
  readonly label?: string;
  readonly registry?: HarnessWorkerRegistryPort;
  readonly unifiedRegistry?: UnifiedWorkerRegistry;
  readonly surfaceBus?: HarnessSurfaceBus;
  readonly onCompletionEvent?: (event: CapsuleDoneEvent) => void;
  readonly goalLoopOpts?: GoalLoopOptions;
  readonly now?: () => number;
}

/**
 * Run a real `runGoalLoop` child registered as a `pane-agent` worker with one-door `stop`
 * and unified `CapsuleDoneEvent` emission across TUI & Telegram surfaces.
 */
export async function runGoalLoopAsWorker(
  ctx: CoreTurnContext,
  opts: RunGoalLoopAsWorkerOpts,
): Promise<{ readonly result: GoalLoopResult; readonly handle: HarnessWorkerHandle; readonly event: CapsuleDoneEvent | null }> {
  const abortController = new AbortController();
  const outerSignal = ctx.signal;
  const onOuterAbort = () => abortController.abort(outerSignal?.reason);
  if (outerSignal?.aborted) abortController.abort(outerSignal.reason);
  else outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

  const nowFn = opts.now ?? Date.now;
  const handle = spawnHarnessWorker({
    workerId: opts.workerId,
    kind: 'goal-loop',
    goal: opts.goal,
    sessionId: ctx.sessionId,
    ...(opts.label ? { label: opts.label } : {}),
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.unifiedRegistry ? { unifiedRegistry: opts.unifiedRegistry } : {}),
    ...(opts.surfaceBus ? { surfaceBus: opts.surfaceBus } : {}),
    ...(opts.onCompletionEvent ? { onCompletionEvent: opts.onCompletionEvent } : {}),
    onStop: (reason) => { abortController.abort(reason ?? 'stopped'); },
    now: nowFn,
  });

  try {
    const result = await runGoalLoop(
      { ...ctx, signal: abortController.signal },
      { objective: opts.goal, ...opts.goalLoopOpts },
    );
    const endedAt = nowFn();
    const event = capsuleDoneFromGoalLoop({
      runId: opts.workerId,
      sessionId: ctx.sessionId,
      ...(opts.label ? { label: opts.label } : {}),
      stopReason: handle.stopped ? 'aborted' : result.stopReason,
      goalComplete: !handle.stopped && result.goalComplete,
      startedAt: handle.startedAt,
      endedAt,
      ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
    });
    if (event) handle.complete(event);
    else handle.markNeedsApproval(result.stopReason);
    return { result, handle, event: handle.lastCompletion ?? event };
  } finally {
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}
