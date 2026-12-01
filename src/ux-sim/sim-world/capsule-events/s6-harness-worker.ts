// SIM-WORLD capsule-events · S6-HARNESS-WORKER (HARNESS-AS-WORKER · WORKER-UNIFY §6-7):
//   1. Fake-LLM `goal-loop` child (real `runGoalLoopAsWorker` -> `runGoalLoop`) registered as `pane-agent`
//      in WorkerRegistryStore + UnifiedWorkerRegistry; emits ONE `CapsuleDoneEvent` delivered identically to TUI & Telegram.
//   2. `run-detached` HITL child (real `dispatchRunDevHarnessDetached`) registered as `pane-agent`; observes
//      `working -> needs-approval -> working -> done` across real `HITLREQ:`/`HITLRES:` relay and emits ONE `CapsuleDoneEvent`
//      delivered identically to TUI & Telegram.
//   3. One-door `stop` (`unifiedRegistry.stop`) aborts a running harness child, transitions registry to `failed`,
//      and emits ONE `cancelled` `CapsuleDoneEvent`.
//   4. Verifies `LEGACY_HARNESS_FALLBACK_EXPIRY` (`IdleEventWake` & `PROGRESS_FRAME` expire 2026-12-10).
//   Deterministic across seeds 1..5 and `--engine both`.
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import type { CoreTurnContext, CoreTurnResult } from '../../../core-turn/types.js';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import { encodeHitlReq } from '../../../harness/detached-hitl.js';
import { dispatchRunDevHarnessDetached, encodeDetachedProgressFrame } from '../../../harness/dispatch-detached.js';
import { DEFAULT_EXPIRIES } from '../../../kit/resource-facts/defaults.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { LEGACY_HARNESS_FALLBACK_EXPIRY } from '../../../turn-capsule/capsule-sources.js';
import {
  createHarnessSurfaceBus,
  runGoalLoopAsWorker,
  type HarnessSurfaceDelivery,
} from '../../../turn-capsule/harness-worker.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface HarnessS6Universe {
  readonly root: string;
  readonly registryDbPath: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<HarnessS6Universe>[] = [{
  id: 'HARNESS-S6-UNIVERSE',
  title: 'isolated WorkerRegistryStore + UnifiedWorkerRegistry + surface bus for S6 harness worker',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `harness-s6-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    return { root, registryDbPath: join(root, 'worker-registry.sqlite') };
  },
}];

async function runS6HarnessWorkerScenario(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<HarnessS6Universe>('HARNESS-S6-UNIVERSE');
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const clockBaseMs = Date.UTC(2026, 11, 1, 3, ctx.seed, 0);
  let tick = 0;
  const nowMs = () => clockBaseMs + (tick++) * 1000;

  // 0. Legacy fallback expiry ledger check (sourced from resource-facts defaults)
  const expectedIdleExpiry = DEFAULT_EXPIRIES['harness-legacy-idle-event-wake'];
  const expectedFrameExpiry = DEFAULT_EXPIRIES['harness-legacy-progress-frame'];
  if (!expectedIdleExpiry || !expectedFrameExpiry
    || LEGACY_HARNESS_FALLBACK_EXPIRY.IdleEventWake.expiresOn !== expectedIdleExpiry
    || LEGACY_HARNESS_FALLBACK_EXPIRY.PROGRESS_FRAME.expiresOn !== expectedFrameExpiry) {
    return { ok: false, reason: 'legacy fallback expiry mismatch', diff: JSON.stringify(LEGACY_HARNESS_FALLBACK_EXPIRY) };
  }

  const registry = new WorkerRegistryStore(env.registryDbPath, () => new Date(nowMs()));
  const unified = createUnifiedWorkerRegistry({ now: () => new Date(nowMs()) });
  const surfaceBus = createHarnessSurfaceBus();
  const tuiSeen: HarnessSurfaceDelivery[] = [];
  const telegramSeen: HarnessSurfaceDelivery[] = [];
  surfaceBus.subscribe('tui', (d) => tuiSeen.push(d));
  surfaceBus.subscribe('telegram', (d) => telegramSeen.push(d));

  try {
    // 1. Fake-LLM goal-loop child (S6) registered as pane-agent -> ONE completion event to TUI & Telegram
    const goalWorkerId = `goal-s6-${tag}`;
    const goalCtx = {
      sessionId: `sess-${tag}`,
      messages: [{ role: 'user', content: `Complete S6 goal (${tag})` }],
      tools: [],
      dispatchTool: async () => null,
      signal: new AbortController().signal,
    } as CoreTurnContext;

    const goalOutcome = await runGoalLoopAsWorker(goalCtx, {
      workerId: goalWorkerId,
      goal: `Complete S6 goal (${tag})`,
      label: `s6-goal-${tag}`,
      registry,
      unifiedRegistry: unified,
      surfaceBus,
      now: nowMs,
      goalLoopOpts: {
        intentStallProvider: null,
        runTurn: async (turnCtx) => {
          const finalText = `S6 goal finished (${tag})`;
          turnCtx.callbacks?.onTurnComplete?.([
            {
              role: 'assistant',
              content: [
                {
                  type: 'tool_use',
                  id: `tu-goal-${tag}`,
                  name: 'update_goal',
                  input: { status: 'complete', evidence: `verified:${tag}` },
                },
                { type: 'text', text: finalText },
              ],
            },
          ]);
          const res: CoreTurnResult = { stopReason: 'end_turn', finalText };
          return res;
        },
      },
    });

    const goalRow = registry.getWorker(goalWorkerId);
    if (!goalRow || goalRow.kind !== 'pane-agent' || goalRow.actualState !== 'done') {
      return { ok: false, reason: 'goal-loop worker not registered or not done', diff: JSON.stringify(goalRow) };
    }
    const goalTui = tuiSeen.find((d) => d.event.capsuleId === `goal-loop:${goalWorkerId}`);
    const goalTg = telegramSeen.find((d) => d.event.capsuleId === `goal-loop:${goalWorkerId}`);
    if (!goalTui || !goalTg || goalTui.event !== goalTg.event || goalTui.event.status !== 'ok') {
      return { ok: false, reason: 'goal-loop completion not identical on TUI and Telegram', diff: JSON.stringify({ tui: goalTui?.event, tg: goalTg?.event }) };
    }

    // 2. run-detached HITL child registered as pane-agent -> working -> needs-approval -> working -> done
    const detachedRunId = `run-0000000${ctx.seed}-0000-4000-8000-10000000000${ctx.seed}`;
    let hitlAnswered = false;
    const fakeSpawn = (() => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdinLines: string[] = [];
      const child = Object.assign(new EventEmitter(), {
        pid: 42000 + ctx.seed,
        stdout,
        stderr,
        stdin: {
          write: (chunk: string) => {
            stdinLines.push(chunk);
            if (chunk.includes('HITLRES:')) {
              hitlAnswered = true;
              stdout.write(`RESULT:detached-hitl-ok-${tag}\n`);
              stdout.end();
              stderr.end();
              queueMicrotask(() => child.emit('exit', 0));
            }
            return true;
          },
        },
        kill: () => {
          queueMicrotask(() => child.emit('exit', 143));
          return true;
        },
      });
      queueMicrotask(() => {
        stdout.write(`${encodeDetachedProgressFrame({ version: 1, kind: 'step', seq: 1, humanLine: `working ${tag}` })}\n`);
        stdout.write(`${encodeHitlReq({ id: `hitl-${tag}`, kind: 'confirm', req: { title: 'Approve step', detail: `seed ${ctx.seed}` } as never })}\n`);
      });
      return child;
    }) as unknown as typeof spawn;

    const detachedOut = await dispatchRunDevHarnessDetached(
      { runId: detachedRunId, objective: `detached-hitl-${tag}`, auto_drive: 'safe' },
      {
        workerRegistry: registry,
        unifiedRegistry: unified,
        surfaceBus,
        sessionId: `sess-${tag}`,
        spawnProcess: fakeSpawn,
        now: nowMs,
        hitlRelay: {
          confirm: async () => true,
          question: async () => null,
        },
      },
    );

    const detachedRow = registry.getWorker(detachedRunId);
    const detachedStates = registry.eventsSince(0)
      .filter((ev) => ev.workerId === detachedRunId && ev.type === 'state')
      .map((ev) => `${ev.fromState}->${ev.toState}`);
    const detTui = tuiSeen.find((d) => d.event.capsuleId === `detached:${detachedRunId}`);
    const detTg = telegramSeen.find((d) => d.event.capsuleId === `detached:${detachedRunId}`);

    if (!hitlAnswered || !detachedOut.output.includes(`detached-hitl-ok-${tag}`)) {
      return { ok: false, reason: 'detached HITL did not complete', diff: JSON.stringify({ hitlAnswered, detachedOut }) };
    }
    if (!detachedRow || detachedRow.kind !== 'pane-agent' || detachedRow.actualState !== 'done') {
      return { ok: false, reason: 'detached worker row invalid', diff: JSON.stringify(detachedRow) };
    }
    if (detachedStates.join(',') !== 'working->needs-approval,needs-approval->working,working->done') {
      return { ok: false, reason: 'detached HITL state transitions mismatch', diff: detachedStates.join(',') };
    }
    if (!detTui || !detTg || detTui.event !== detTg.event || detTui.event.status !== 'ok') {
      return { ok: false, reason: 'detached completion not identical on TUI and Telegram', diff: JSON.stringify({ detTui, detTg }) };
    }

    // 3. One-door `stop` interrupts a live harness child
    const stopRunId = `run-0000000${ctx.seed}-0000-4000-8000-20000000000${ctx.seed}`;
    let killedSignal: string | null = null;
    const stoppableSpawn = (() => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), {
        pid: 43000 + ctx.seed,
        stdout,
        stderr,
        stdin: { write: () => true },
        kill: (sig?: string) => {
          killedSignal = sig ?? 'SIGTERM';
          stdout.end();
          stderr.end();
          queueMicrotask(() => child.emit('exit', 143));
          return true;
        },
      });
      return child;
    }) as unknown as typeof spawn;

    const stopPending = dispatchRunDevHarnessDetached(
      { runId: stopRunId, objective: `stoppable-${tag}`, auto_drive: 'on' },
      {
        workerRegistry: registry,
        unifiedRegistry: unified,
        surfaceBus,
        sessionId: `sess-${tag}`,
        spawnProcess: stoppableSpawn,
        now: nowMs,
      },
    );
    const stoppedViaDoor = unified.stop(stopRunId, `operator-stop-${tag}`);
    await stopPending;
    const stopRow = registry.getWorker(stopRunId);
    const stopTui = tuiSeen.find((d) => d.event.capsuleId === `run-detached:${stopRunId}`);
    if (!stoppedViaDoor || killedSignal !== 'SIGTERM' || stopRow?.actualState !== 'failed' || stopTui?.event.status !== 'cancelled') {
      return {
        ok: false,
        reason: 'one-door stop did not interrupt harness child',
        diff: JSON.stringify({ stoppedViaDoor, killedSignal, actualState: stopRow?.actualState, status: stopTui?.event.status }),
      };
    }

    ctx.recorder.event('harness-s6:worker', {
      seed: ctx.seed,
      engine: ctx.engine,
      goalWorkerId,
      goalStatus: goalOutcome.event?.status ?? null,
      detachedRunId,
      detachedStates,
      stopRunId,
      killedSignal,
      tuiCount: tuiSeen.length,
      telegramCount: telegramSeen.length,
      expiry: LEGACY_HARNESS_FALLBACK_EXPIRY,
    });

    return { ok: true };
  } finally {
    unified.dispose();
    registry.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'S6-HARNESS-WORKER',
    title: 'goal-loop + run-detached HITL registered as pane-agent workers, shared TUI/Telegram completion event & one-door stop',
    devices: ['HARNESS-S6-UNIVERSE'],
    run: runS6HarnessWorkerScenario,
  },
];
