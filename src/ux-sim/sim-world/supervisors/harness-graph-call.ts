// SIM-WORLD supervisors · SUP-HARNESS-GRAPH-CALL (HARNESS-AS-WORKER · WORKER-UNIFY §6-7 · APGW §6f junction (b)):
//   Synthetic loop agent dispatches v3.3 `graph-call` through the exact same `spawnHarnessWorker` contract,
//   registers as a `pane-agent` worker in WorkerRegistryStore + UnifiedWorkerRegistry, delivers ONE
//   `CapsuleDoneEvent` across TUI/Telegram + effect-window judge, and supports one-door `stop`.
//   Deterministic across seeds 1..5 and `--engine both`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import {
  evaluateEffectWindowFromCompletion,
  executeLoopGraphCall,
} from '../../../graph-runner/harness-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createHarnessSurfaceBus } from '../../../turn-capsule/harness-worker.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface GraphCallUniverse {
  readonly root: string;
  readonly registryDbPath: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<GraphCallUniverse>[] = [{
  id: 'SUP-HARNESS-GRAPH-CALL-UNIVERSE',
  title: 'isolated WorkerRegistryStore + UnifiedWorkerRegistry for loop-agent graph-call + effect-window judgment',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `sup-graph-call-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    return { root, registryDbPath: join(root, 'worker-registry.sqlite') };
  },
}];

async function runSupHarnessGraphCall(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<GraphCallUniverse>('SUP-HARNESS-GRAPH-CALL-UNIVERSE');
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const t0 = Date.UTC(2026, 11, 1, 4, ctx.seed, 0);
  let clock = t0;
  const nowMs = () => { clock += 1000; return clock; };

  const registry = new WorkerRegistryStore(env.registryDbPath, () => new Date(nowMs()));
  const unified = createUnifiedWorkerRegistry({ now: () => new Date(nowMs()) });
  const surfaceBus = createHarnessSurfaceBus();

  try {
    const simGraphId = `sim-graph-${tag}`;
    const runId = `run-gc-${tag}`;
    const dispatchedAtMs = clock;
    const kpiBefore = { redCount: 3 + ctx.seed };
    const kpiAfter = { redCount: 0 };

    const callRes = await executeLoopGraphCall({
      loopId: 'loop-synth',
      graphId: simGraphId,
      runId,
      sessionId: `sup-sess-${tag}`,
      goal: `Repair red cells (${tag})`,
      registry,
      unifiedRegistry: unified,
      surfaceBus,
      now: nowMs,
      invokeGraph: async ({ runId: invokedRunId }) => ({
        graphId: simGraphId,
        runId: invokedRunId,
        status: 'done',
        dryRun: false,
      }),
    });

    const workerId = `loop-synth:${simGraphId}:${runId}`;
    const regRow = registry.getWorker(workerId);
    if (!regRow || regRow.kind !== 'pane-agent' || regRow.actualState !== 'done') {
      return { ok: false, reason: 'graph-call not registered as pane-agent or not done', diff: JSON.stringify(regRow) };
    }
    if (!callRes.event || callRes.event.kind !== 'graph' || callRes.event.status !== 'ok') {
      return { ok: false, reason: 'missing graph capsule-done completion event', diff: JSON.stringify(callRes.event) };
    }

    const effectVerdict = evaluateEffectWindowFromCompletion({
      loopId: 'loop-synth',
      windowMin: 15,
      dispatchedAtMs,
      completionEvent: callRes.event,
      kpiBefore,
      kpiAfter,
      expectImproved: (before, after) => after.redCount < before.redCount,
    });
    if (effectVerdict.verdict !== 'effective' || !effectVerdict.improved || effectVerdict.capsuleId !== callRes.event.capsuleId) {
      return { ok: false, reason: 'effect window verdict mismatch', diff: JSON.stringify(effectVerdict) };
    }

    // One-door stop on a running graph-call
    const stopRunId = `run-gc-stop-${tag}`;
    const stopWorkerId = `loop-synth:${simGraphId}:${stopRunId}`;
    let abortObserved = false;
    const stopRes = await executeLoopGraphCall({
      loopId: 'loop-synth',
      graphId: simGraphId,
      runId: stopRunId,
      sessionId: `sup-sess-${tag}`,
      goal: `Stoppable graph-call (${tag})`,
      registry,
      unifiedRegistry: unified,
      surfaceBus,
      now: nowMs,
      invokeGraph: async ({ runId: invokedRunId, signal }) => {
        unified.stop(stopWorkerId, 'supervisor-stop');
        abortObserved = signal.aborted;
        return { graphId: simGraphId, runId: invokedRunId, status: 'failed', dryRun: false };
      },
    });
    const stopRow = registry.getWorker(stopWorkerId);
    const failedEffect = evaluateEffectWindowFromCompletion({
      loopId: 'loop-synth',
      windowMin: 15,
      dispatchedAtMs: clock,
      completionEvent: stopRes.event,
      kpiBefore,
      kpiAfter: kpiBefore,
      expectImproved: (before, after) => after.redCount < before.redCount,
    });
    if (!abortObserved || stopRow?.actualState !== 'failed' || failedEffect.verdict !== 'failed') {
      return {
        ok: false,
        reason: 'stopped graph-call did not abort or mark effect failed',
        diff: JSON.stringify({ abortObserved, actualState: stopRow?.actualState, failedEffect }),
      };
    }

    ctx.recorder.event('sup-harness:graph-call', {
      seed: ctx.seed,
      engine: ctx.engine,
      workerId,
      capsuleId: callRes.event.capsuleId,
      effectVerdict,
      stopWorkerId,
      abortObserved,
      failedEffectVerdict: failedEffect.verdict,
      surfaceDeliveries: surfaceBus.deliveries.length,
    });
    return { ok: true };
  } finally {
    unified.dispose();
    registry.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-HARNESS-GRAPH-CALL',
    title: 'synthetic loop agent graph-call spawns via shared harness worker contract and effect-window judges its completion event',
    devices: ['SUP-HARNESS-GRAPH-CALL-UNIVERSE'],
    run: runSupHarnessGraphCall,
  },
];
