// ELS-POD-TAB (WORKER-UNIFY §6-8) — Pod tab worker-registry adapter & harness-stop owner path.
//
// A Pod tab is a TAB whose foreground executable is `kubectl` (place: { host, runtime: 'pod' }).
// It registers as a `kind: 'pod'` worker in UnifiedWorkerRegistry (and optionally mirrors into
// WorkerRegistryStore), and its stop path delegates to `stopHarnessRun(runId, ...)` when a
// verified runId is bound — never guessing pod names or deleting pods directly.
import { debug } from '../debug/log.js';
import {
  stopHarnessRun,
  type HarnessStopDeps,
  type HarnessStopResult,
} from '../harness/harness-stop.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type {
  UnifiedWorker,
  WorkerCompletionOutcome,
  WorkerPlace,
  WorkerState,
} from './worker-registry.js';

const FULL_RUN_ID_IN_TEXT = /\b(run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const SAFE_RUN_ID = /^run-[A-Za-z0-9][A-Za-z0-9_-]*$/;

export interface PodTabPlace extends WorkerPlace {
  readonly host: string;
  readonly runtime: 'pod';
}

export interface PodTabStopContext {
  readonly paneId: string;
  readonly runId: string | null;
  readonly command: readonly string[];
  readonly place: PodTabPlace;
  readonly reason?: string;
}

export type PodTabStopHandler = (
  ctx: PodTabStopContext,
) => Promise<HarnessStopResult | null | void> | HarnessStopResult | null | void;

export type PodWorkerRegistryMirror = Pick<
  WorkerRegistryStore,
  'registerWorker' | 'setActualState' | 'appendEvent' | 'getWorker'
>;

/**
 * Extract a verified harness `runId` from a Pod tab's `kubectl` argv.
 * Accepts only explicit label selectors (`elanous.run=...` / `elanous.child-run=...`),
 * explicit `--run-id`, or a full UUID `run-<uuid>` embedded in an arg. Never guesses.
 */
export function extractPodRunId(command: readonly string[]): string | null {
  for (let i = 0; i < command.length; i += 1) {
    const token = command[i]!;
    if ((token === '-l' || token === '--selector' || token === '--run-id') && i + 1 < command.length) {
      const next = command[i + 1]!;
      const labelMatch = /(?:^|,)elanous\.(?:child-)?run=([A-Za-z0-9][A-Za-z0-9_-]*)(?:,|$)/.exec(next);
      if (labelMatch && SAFE_RUN_ID.test(labelMatch[1]!)) return labelMatch[1]!;
      if (token === '--run-id' && SAFE_RUN_ID.test(next)) return next;
    }
    if (token.startsWith('--selector=')) {
      const val = token.slice('--selector='.length);
      const labelMatch = /(?:^|,)elanous\.(?:child-)?run=([A-Za-z0-9][A-Za-z0-9_-]*)(?:,|$)/.exec(val);
      if (labelMatch && SAFE_RUN_ID.test(labelMatch[1]!)) return labelMatch[1]!;
    }
    if (token.startsWith('-l') && token.length > 2) {
      const val = token.slice(2);
      const labelMatch = /(?:^|,)elanous\.(?:child-)?run=([A-Za-z0-9][A-Za-z0-9_-]*)(?:,|$)/.exec(val);
      if (labelMatch && SAFE_RUN_ID.test(labelMatch[1]!)) return labelMatch[1]!;
    }
    if (token.startsWith('--run-id=')) {
      const val = token.slice('--run-id='.length);
      if (SAFE_RUN_ID.test(val)) return val;
    }
    const uuidMatch = FULL_RUN_ID_IN_TEXT.exec(token);
    if (uuidMatch) return uuidMatch[1]!;
  }
  return null;
}

/**
 * Owner stop path for a Pod tab: delegates to `stopHarnessRun` when bound to a verified runId.
 * Returns null (fail-closed) if no verified runId is present — never deletes pods directly.
 */
export async function stopPodTabViaHarness(
  ctx: PodTabStopContext,
  deps: HarnessStopDeps,
  contexts?: readonly string[],
): Promise<HarnessStopResult | null> {
  if (!ctx.runId) {
    try {
      debug.log('els.pod-tab', 'stop-no-runid', { paneId: ctx.paneId, reason: ctx.reason ?? null });
    } catch { /* fail-soft */ }
    return null;
  }
  const result = await stopHarnessRun(ctx.runId, deps, contexts);
  try {
    debug.log('els.pod-tab', 'harness-stopped', {
      paneId: ctx.paneId,
      runId: ctx.runId,
      process: result.process,
      jobsDeleted: result.jobsDeleted,
      reason: ctx.reason ?? null,
    });
  } catch { /* fail-soft */ }
  return result;
}

export interface PodTabWorkerHandle {
  readonly worker: UnifiedWorker;
  readonly runId: string | null;
  notifyExit(outcome: Exclude<WorkerCompletionOutcome, 'stopped'>, reason?: string | null): void;
  markStopped(reason?: string | null): void;
}

/**
 * Create a `UnifiedWorker` (`kind: 'pod'`, `place: { runtime: 'pod', host }`) representing one live Pod tab,
 * optionally mirrored into a `WorkerRegistryStore` row.
 */
export function createPodTabUnifiedWorker(opts: {
  readonly paneId: string;
  readonly title: string;
  readonly place: PodTabPlace;
  readonly command: readonly string[];
  readonly stopPane: (reason?: string) => void;
  readonly registryMirror?: PodWorkerRegistryMirror;
}): PodTabWorkerHandle {
  const runId = extractPodRunId(opts.command);
  let state: WorkerState = 'working';
  let settled = false;
  const listeners = new Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>();

  if (opts.registryMirror) {
    try {
      if (!opts.registryMirror.getWorker(opts.paneId)) {
        opts.registryMirror.registerWorker({
          id: opts.paneId,
          kind: 'cli',
          goal: runId ? `pod:${runId}` : `pod:${opts.title}`,
          command: opts.command.join(' '),
          paneId: opts.paneId,
          bindings: ['els-control', 'pty'],
        });
      }
    } catch { /* mirror is best-effort */ }
  }

  const mirrorState = (next: WorkerState): void => {
    if (!opts.registryMirror) return;
    try {
      opts.registryMirror.setActualState(opts.paneId, next);
      if (next === 'done' || next === 'failed') {
        opts.registryMirror.appendEvent({ workerId: opts.paneId, type: 'result', paneId: opts.paneId });
      }
    } catch { /* mirror is best-effort */ }
  };

  const emitCompletion = (outcome: WorkerCompletionOutcome, reason: string | null): void => {
    if (settled) return;
    settled = true;
    state = outcome === 'done' ? 'done' : 'failed';
    mirrorState(state);
    for (const cb of listeners) {
      try { cb(outcome, reason); } catch { /* isolate listener failure */ }
    }
  };

  const worker: UnifiedWorker = {
    id: opts.paneId,
    kind: 'pod',
    title: opts.title,
    host: opts.place.host,
    place: opts.place,
    get state() { return state; },
    stop(reason?: string) {
      if (!settled) {
        settled = true;
        state = 'failed';
        mirrorState('failed');
      }
      opts.stopPane(reason);
    },
    onCompletion(cb) {
      listeners.add(cb);
      return { dispose: () => { listeners.delete(cb); } };
    },
  };

  return {
    worker,
    runId,
    notifyExit(outcome, reason = null) { emitCompletion(outcome, reason); },
    markStopped(reason = null) { emitCompletion('stopped', reason); },
  };
}
