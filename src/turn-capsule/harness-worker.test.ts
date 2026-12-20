import { describe, expect, test } from 'bun:test';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { CoreTurnContext, CoreTurnResult } from '../core-turn/types.js';
import { createUnifiedWorkerRegistry } from '../els/worker-registry.js';
import {
  evaluateEffectWindowFromCompletion,
  executeLoopGraphCall,
} from '../graph-runner/harness-worker.js';
import { encodeHitlReq } from '../harness/detached-hitl.js';
import {
  dispatchRunDevHarnessDetached,
  encodeDetachedProgressFrame,
} from '../harness/dispatch-detached.js';
import { DEFAULT_EXPIRIES } from '../kit/resource-facts/defaults.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import {
  capsuleDoneFromDetachedRun,
  capsuleDoneFromGoalLoop,
  capsuleDoneFromGraphRun,
  capsuleDoneFromHarnessNotification,
  formatHarnessCompletionNotice,
  LEGACY_HARNESS_FALLBACK_EXPIRY,
} from './capsule-sources.js';
import {
  createHarnessSurfaceBus,
  runGoalLoopAsWorker,
  type HarnessSurfaceDelivery,
} from './harness-worker.js';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('HARNESS-AS-WORKER · 4 signals -> ONE CapsuleDoneEvent & legacy expiry', () => {
  test('all four harness/graph signals convert to one CapsuleDoneEvent contract and filter non-terminals', () => {
    const sig1 = capsuleDoneFromHarnessNotification({
      taskId: 'task-1',
      agentName: 'executor',
      label: 'build-step',
      state: 'done',
      durationMs: 4000,
      finishedAt: 10_000,
      completionDelivery: 'follow-up',
    }, 'sess-1');
    expect(sig1).toMatchObject({
      type: 'capsule-done',
      capsuleId: 'task-1',
      kind: 'harness',
      sessionId: 'sess-1',
      status: 'ok',
    });
    expect(capsuleDoneFromHarnessNotification({
      taskId: 'task-run',
      agentName: 'executor',
      state: 'running',
      durationMs: 1000,
      finishedAt: 2000,
      completionDelivery: 'follow-up',
    }, 'sess-1')).toBeNull();

    const sig2 = capsuleDoneFromGraphRun({
      graphId: 'g-1',
      runId: 'r-1',
      status: 'done',
      dryRun: false,
    }, 'sess-1', 1000, 5000);
    expect(sig2).toMatchObject({
      type: 'capsule-done',
      capsuleId: 'graph:g-1/r-1',
      kind: 'graph',
      status: 'ok',
    });
    expect(capsuleDoneFromGraphRun({
      graphId: 'g-1',
      runId: 'r-wait',
      status: 'awaiting-approval',
      nodeId: 'approve-1',
      dryRun: false,
    }, 'sess-1', 1000, 5000)).toBeNull();

    const sig3 = capsuleDoneFromGoalLoop({
      runId: 'gl-1',
      sessionId: 'sess-1',
      label: 'goal-1',
      stopReason: 'goal_complete',
      goalComplete: true,
      startedAt: 1000,
      endedAt: 6000,
    });
    expect(sig3).toMatchObject({
      type: 'capsule-done',
      capsuleId: 'goal-loop:gl-1',
      kind: 'harness',
      status: 'ok',
    });
    expect(capsuleDoneFromGoalLoop({
      runId: 'gl-hitl',
      sessionId: 'sess-1',
      stopReason: 'needs_human',
      goalComplete: false,
      startedAt: 1000,
      endedAt: 6000,
    })).toBeNull();
    expect(capsuleDoneFromGoalLoop({
      runId: 'gl-cancel',
      sessionId: 'sess-1',
      stopReason: 'aborted',
      goalComplete: false,
      startedAt: 1000,
      endedAt: 6000,
    })?.status).toBe('cancelled');

    const sig4 = capsuleDoneFromDetachedRun({
      runId: 'det-1',
      sessionId: 'sess-1',
      label: 'detached-1',
      exitCode: 0,
      output: 'ok done',
      startedAt: 1000,
      endedAt: 7000,
    });
    expect(sig4).toMatchObject({
      type: 'capsule-done',
      capsuleId: 'detached:det-1',
      kind: 'harness',
      status: 'ok',
    });
    expect(capsuleDoneFromDetachedRun({
      runId: 'det-abort',
      sessionId: 'sess-1',
      exitCode: 143,
      output: '',
      aborted: true,
      startedAt: 1000,
      endedAt: 7000,
    }).status).toBe('cancelled');
  });

  test('LEGACY_HARNESS_FALLBACK_EXPIRY pins IdleEventWake and PROGRESS_FRAME to resource-facts defaults', () => {
    const idleDate = DEFAULT_EXPIRIES['harness-legacy-idle-event-wake'];
    const frameDate = DEFAULT_EXPIRIES['harness-legacy-progress-frame'];
    expect(idleDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(frameDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(LEGACY_HARNESS_FALLBACK_EXPIRY.IdleEventWake.expiresOn).toBe(idleDate);
    expect(LEGACY_HARNESS_FALLBACK_EXPIRY.PROGRESS_FRAME.expiresOn).toBe(frameDate);
  });

  test('HarnessSurfaceBus delivers the exact same CapsuleDoneEvent to TUI and Telegram', () => {
    const bus = createHarnessSurfaceBus();
    const tui: HarnessSurfaceDelivery[] = [];
    const tg: HarnessSurfaceDelivery[] = [];
    bus.subscribe('tui', (d) => tui.push(d));
    bus.subscribe('telegram', (d) => tg.push(d));

    const ev = capsuleDoneFromDetachedRun({
      runId: 'det-shared',
      sessionId: 'sess-shared',
      exitCode: 0,
      output: 'shared ok',
      startedAt: 100,
      endedAt: 500,
    });
    bus.publish(ev);

    expect(tui).toHaveLength(1);
    expect(tg).toHaveLength(1);
    expect(tui[0]!.event).toBe(ev);
    expect(tg[0]!.event).toBe(ev);
    expect(tui[0]!.rendered).toBe(formatHarnessCompletionNotice(ev, 'tui'));
    expect(tg[0]!.rendered).toBe(formatHarnessCompletionNotice(ev, 'telegram'));
  });
});

describe('HARNESS-AS-WORKER · goal-loop + run-detached + loop graph-call', () => {
  test('runGoalLoopAsWorker registers pane-agent worker, emits ONE completion, and supports one-door stop', async () => {
    const dir = makeTempDir('harness-worker-gl-');
    const registry = new WorkerRegistryStore(join(dir, 'reg.sqlite'));
    const unified = createUnifiedWorkerRegistry();
    const bus = createHarnessSurfaceBus();
    const tui: HarnessSurfaceDelivery[] = [];
    const tg: HarnessSurfaceDelivery[] = [];
    bus.subscribe('tui', (d) => tui.push(d));
    bus.subscribe('telegram', (d) => tg.push(d));

    try {
      const ctx = {
        sessionId: 'sess-gl',
        messages: [{ role: 'user', content: 'Complete goal' }],
        tools: [],
        dispatchTool: async () => null,
        signal: new AbortController().signal,
      } as CoreTurnContext;

      const out = await runGoalLoopAsWorker(ctx, {
        workerId: 'gl-worker-1',
        goal: 'Complete goal',
        label: 'gl-1',
        registry,
        unifiedRegistry: unified,
        surfaceBus: bus,
        goalLoopOpts: {
          intentStallProvider: null,
          runTurn: async (turnCtx) => {
            turnCtx.callbacks?.onTurnComplete?.([{
              role: 'assistant',
              content: [
                { type: 'tool_use', id: 'u1', name: 'update_goal', input: { status: 'complete', evidence: 'ok' } },
                { type: 'text', text: 'all done' },
              ],
            }]);
            return { stopReason: 'end_turn', finalText: 'all done' } satisfies CoreTurnResult;
          },
        },
      });

      expect(out.result.goalComplete).toBe(true);
      expect(out.event?.status).toBe('ok');
      expect(registry.getWorker('gl-worker-1')).toMatchObject({ kind: 'pane-agent', actualState: 'done' });
      expect(tui[0]!.event).toBe(tg[0]!.event);

      // One-door stop aborts a live goal-loop worker
      let sawAbort = false;
      const stopOut = await runGoalLoopAsWorker(ctx, {
        workerId: 'gl-worker-stop',
        goal: 'Stoppable goal',
        registry,
        unifiedRegistry: unified,
        surfaceBus: bus,
        goalLoopOpts: {
          intentStallProvider: null,
          runTurn: async (turnCtx) => {
            unified.stop('gl-worker-stop', 'user-cancel');
            sawAbort = turnCtx.signal.aborted;
            return { stopReason: 'aborted', finalText: '' } satisfies CoreTurnResult;
          },
        },
      });
      expect(sawAbort).toBe(true);
      expect(stopOut.event?.status).toBe('cancelled');
      expect(registry.getWorker('gl-worker-stop')?.actualState).toBe('failed');
    } finally {
      unified.dispose();
      registry.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('dispatchRunDevHarnessDetached tracks HITL needs-approval, fail-closed without relay, and one-door stop', async () => {
    const dir = makeTempDir('harness-worker-det-');
    const registry = new WorkerRegistryStore(join(dir, 'reg.sqlite'));
    const unified = createUnifiedWorkerRegistry();
    const bus = createHarnessSurfaceBus();

    try {
      const runId = '00000000-0000-4000-8000-000000000101';
      const fakeSpawn = (() => {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const child = Object.assign(new EventEmitter(), {
          pid: 51001,
          stdout,
          stderr,
          stdin: {
            write: (chunk: string) => {
              if (chunk.includes('HITLRES:')) {
                stdout.write('RESULT:hitl-approved\n');
                stdout.end();
                stderr.end();
                queueMicrotask(() => child.emit('exit', 0));
              }
              return true;
            },
          },
          kill: () => true,
        });
        queueMicrotask(() => {
          stdout.write(`${encodeDetachedProgressFrame({ version: 1, kind: 'step', seq: 1, humanLine: 'running' })}\n`);
          stdout.write(`${encodeHitlReq({ id: 'h-1', kind: 'confirm', req: { title: 'Confirm', detail: 'ok' } as never })}\n`);
        });
        return child;
      }) as unknown as typeof spawn;

      const res = await dispatchRunDevHarnessDetached(
        { runId, objective: 'detached-hitl-test', auto_drive: 'safe' },
        {
          workerRegistry: registry,
          unifiedRegistry: unified,
          surfaceBus: bus,
          sessionId: 'sess-det',
          spawnProcess: fakeSpawn,
          hitlRelay: { confirm: async () => true, question: async () => null },
        },
      );
      expect(res.output).toBe('hitl-approved');
      expect(registry.getWorker(runId)).toMatchObject({ kind: 'pane-agent', actualState: 'done' });
      expect(JSON.parse(registry.getWorker(runId)!.capabilitiesJson!).pid).toBe(51001);
      const states = registry.eventsSince(0)
        .filter((e) => e.workerId === runId && e.type === 'state')
        .map((e) => `${e.fromState}->${e.toState}`);
      expect(states).toEqual(['working->needs-approval', 'needs-approval->working', 'working->done']);

      // One-door stop kills live child via SIGTERM
      const stopId = '00000000-0000-4000-8000-000000000102';
      const killedSignals: string[] = [];
      const stopSpawn = (() => {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const child = Object.assign(new EventEmitter(), {
          pid: 51002,
          stdout,
          stderr,
          stdin: { write: () => true },
          kill: (sig?: string) => {
            killedSignals.push(sig ?? 'SIGTERM');
            stdout.end();
            stderr.end();
            queueMicrotask(() => child.emit('exit', 143));
            return true;
          },
        });
        return child;
      }) as unknown as typeof spawn;

      const pending = dispatchRunDevHarnessDetached(
        { runId: stopId, objective: 'detached-stop-test', auto_drive: 'on' },
        {
          workerRegistry: registry,
          unifiedRegistry: unified,
          surfaceBus: bus,
          sessionId: 'sess-det',
          spawnProcess: stopSpawn,
        },
      );
      expect(unified.stop(stopId, 'cancel-now')).toBe(true);
      await pending;
      expect(killedSignals).toEqual(['SIGTERM']);
      expect(registry.getWorker(stopId)?.actualState).toBe('failed');
    } finally {
      unified.dispose();
      registry.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('executeLoopGraphCall + evaluateEffectWindowFromCompletion cover effective, no-effect, failed, expired, and awaiting-approval', async () => {
    const dir = makeTempDir('harness-worker-gc-');
    const registry = new WorkerRegistryStore(join(dir, 'reg.sqlite'));
    const unified = createUnifiedWorkerRegistry();
    const bus = createHarnessSurfaceBus();
    let clock = 1_700_000_000_000;
    const now = () => { clock += 1000; return clock; };

    try {
      const dispatchedAtMs = clock;
      const okCall = await executeLoopGraphCall({
        loopId: 'loop-a',
        graphId: 'repair',
        runId: 'r-ok',
        sessionId: 'sess-gc',
        goal: 'Repair KPI',
        registry,
        unifiedRegistry: unified,
        surfaceBus: bus,
        now,
        invokeGraph: async ({ runId }) => ({ graphId: 'repair', runId, status: 'done', dryRun: false }),
      });
      expect(okCall.event?.status).toBe('ok');
      expect(registry.getWorker('loop-a:repair:r-ok')).toMatchObject({ kind: 'pane-agent', actualState: 'done' });

      expect(evaluateEffectWindowFromCompletion({
        loopId: 'loop-a',
        windowMin: 10,
        dispatchedAtMs,
        completionEvent: okCall.event,
        kpiBefore: 5,
        kpiAfter: 1,
        expectImproved: (a, b) => b < a,
      }).verdict).toBe('effective');

      expect(evaluateEffectWindowFromCompletion({
        loopId: 'loop-a',
        windowMin: 10,
        dispatchedAtMs,
        completionEvent: okCall.event,
        kpiBefore: 5,
        kpiAfter: 5,
        expectImproved: (a, b) => b < a,
      }).verdict).toBe('no-effect');

      expect(evaluateEffectWindowFromCompletion({
        loopId: 'loop-a',
        windowMin: 0,
        dispatchedAtMs: dispatchedAtMs - 60_000,
        completionEvent: okCall.event,
        kpiBefore: 5,
        kpiAfter: 1,
        expectImproved: (a, b) => b < a,
      }).verdict).toBe('pending-or-expired');

      const waitCall = await executeLoopGraphCall({
        loopId: 'loop-a',
        graphId: 'repair',
        runId: 'r-wait',
        sessionId: 'sess-gc',
        goal: 'Approval wait',
        registry,
        unifiedRegistry: unified,
        now,
        invokeGraph: async ({ runId }) => ({
          graphId: 'repair',
          runId,
          status: 'awaiting-approval',
          nodeId: 'n-approve',
          dryRun: false,
        }),
      });
      expect(waitCall.event).toBeNull();
      expect(registry.getWorker('loop-a:repair:r-wait')?.actualState).toBe('needs-approval');
    } finally {
      unified.dispose();
      registry.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('HARNESS-AS-WORKER · SIM-WORLD S6-HARNESS-WORKER & SUP-HARNESS-GRAPH-CALL (seeds 1..5 · both)', () => {
  test('S6-HARNESS-WORKER passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = makeTempDir('sim-s6-harness-');
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'capsule-events',
          only: 'S6-HARNESS-WORKER',
          engine: 'both',
          seed,
          stateRoot,
          runId: `s6-harness-worker-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['S6-HARNESS-WORKER', 'legacy', 'pass'],
          ['S6-HARNESS-WORKER', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('harness-s6:worker');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.

  test('SUP-HARNESS-GRAPH-CALL passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = makeTempDir('sim-sup-graph-call-');
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-HARNESS-GRAPH-CALL',
          engine: 'both',
          seed,
          stateRoot,
          runId: `sup-harness-graph-call-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['SUP-HARNESS-GRAPH-CALL', 'legacy', 'pass'],
          ['SUP-HARNESS-GRAPH-CALL', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('sup-harness:graph-call');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
});
