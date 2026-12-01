// HARNESS-AS-WORKER (0.4.4 P1 · WORKER-UNIFY §6-7 · APGW §6f junction (b)):
// Loop-agent v3.3 `graph-call` action spawns through the exact same `spawnHarnessWorker` entry point
// (`kind: 'graph-call'`, registered as `pane-agent` in WorkerRegistryStore + UnifiedWorkerRegistry),
// and the loop agent's effect-window judge evaluates KPI movement from that contract `CapsuleDoneEvent`.
import { debug } from '../debug/log.js';
import type { UnifiedWorkerRegistry } from '../els/worker-registry.js';
import { capsuleDoneFromGraphRun } from '../turn-capsule/capsule-sources.js';
import type { CapsuleDoneEvent } from '../turn-capsule/contract.js';
import {
  spawnHarnessWorker,
  type HarnessSurfaceBus,
  type HarnessWorkerHandle,
  type HarnessWorkerRegistryPort,
} from '../turn-capsule/harness-worker.js';
import type { GraphRunIdleWake } from './runner.js';

export interface LoopGraphCallOpts {
  readonly loopId: string;
  readonly graphId: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly goal: string;
  readonly registry?: HarnessWorkerRegistryPort;
  readonly unifiedRegistry?: UnifiedWorkerRegistry;
  readonly surfaceBus?: HarnessSurfaceBus;
  readonly onCompletionEvent?: (event: CapsuleDoneEvent) => void;
  readonly invokeGraph: (ctx: { readonly runId: string; readonly signal: AbortSignal }) => Promise<GraphRunIdleWake>;
  readonly now?: () => number;
}

export interface LoopGraphCallOutcome {
  readonly handle: HarnessWorkerHandle;
  readonly wake: GraphRunIdleWake;
  readonly event: CapsuleDoneEvent | null;
}

/**
 * Execute a loop agent's `graph-call` action via the shared harness worker spawn contract.
 */
export async function executeLoopGraphCall(opts: LoopGraphCallOpts): Promise<LoopGraphCallOutcome> {
  const abortController = new AbortController();
  const nowFn = opts.now ?? Date.now;
  const workerId = `${opts.loopId}:${opts.graphId}:${opts.runId}`;
  const handle = spawnHarnessWorker({
    workerId,
    kind: 'graph-call',
    goal: opts.goal,
    sessionId: opts.sessionId,
    label: `${opts.graphId}/${opts.runId}`,
    owner: opts.loopId,
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.unifiedRegistry ? { unifiedRegistry: opts.unifiedRegistry } : {}),
    ...(opts.surfaceBus ? { surfaceBus: opts.surfaceBus } : {}),
    ...(opts.onCompletionEvent ? { onCompletionEvent: opts.onCompletionEvent } : {}),
    onStop: (reason) => { abortController.abort(reason ?? 'graph-call-stopped'); },
    now: nowFn,
  });

  const wake = await opts.invokeGraph({ runId: opts.runId, signal: abortController.signal });
  if (handle.stopped) {
    return { handle, wake, event: handle.lastCompletion };
  }
  const endedAt = nowFn();
  const event = capsuleDoneFromGraphRun(wake, opts.sessionId, handle.startedAt, endedAt);
  if (event) {
    handle.complete(event);
  } else if (wake.status === 'awaiting-approval') {
    handle.markNeedsApproval(`node:${wake.nodeId}`);
  }
  return { handle, wake, event };
}

export interface EffectWindowEvalInput<K> {
  readonly loopId: string;
  readonly windowMin: number;
  readonly dispatchedAtMs: number;
  readonly completionEvent: CapsuleDoneEvent | null;
  readonly kpiBefore: K;
  readonly kpiAfter: K;
  readonly expectImproved: (before: K, after: K) => boolean;
}

export interface EffectWindowVerdict {
  readonly verdict: 'effective' | 'no-effect' | 'failed' | 'pending-or-expired';
  readonly improved: boolean;
  readonly capsuleId: string | null;
  readonly reason: string;
}

/**
 * Judge a loop agent's effect window (`effect{window_min, expect}`) directly from the contract
 * `CapsuleDoneEvent` produced by `executeLoopGraphCall`.
 */
export function evaluateEffectWindowFromCompletion<K>(
  input: EffectWindowEvalInput<K>,
): EffectWindowVerdict {
  const deadlineMs = input.dispatchedAtMs + input.windowMin * 60_000;
  const ev = input.completionEvent;
  let result: EffectWindowVerdict;
  if (!ev || ev.endedAt > deadlineMs) {
    result = {
      verdict: 'pending-or-expired',
      improved: false,
      capsuleId: ev?.capsuleId ?? null,
      reason: ev ? 'completion landed after effect window deadline' : 'no completion event received',
    };
  } else if (ev.status !== 'ok') {
    result = {
      verdict: 'failed',
      improved: false,
      capsuleId: ev.capsuleId,
      reason: `graph-call ended with status=${ev.status}`,
    };
  } else if (input.expectImproved(input.kpiBefore, input.kpiAfter)) {
    result = {
      verdict: 'effective',
      improved: true,
      capsuleId: ev.capsuleId,
      reason: 'kpi improved within effect window',
    };
  } else {
    result = {
      verdict: 'no-effect',
      improved: false,
      capsuleId: ev.capsuleId,
      reason: 'graph-call ok but kpi did not improve',
    };
  }
  try {
    debug.log('loop.effect-window', 'judged', {
      loopId: input.loopId,
      verdict: result.verdict,
      improved: result.improved,
      capsuleId: result.capsuleId,
    });
  } catch { /* fail-soft */ }
  return result;
}
