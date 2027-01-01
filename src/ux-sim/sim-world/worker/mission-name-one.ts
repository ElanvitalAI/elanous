import { writeSyntheticMissionLease } from './mission-env-lease.js';
// SIM-WORLD worker · MISSION-NAME-ONE S5 (WORKER-UNIFY §6-6):
//   1. Scripted `agent-mission` PTY registered as a WorkerRegistryStore worker observes
//      `working -> needs-approval -> working -> done` (plus `result`) and a stalled/failed run.
//   2. `mission-out.ts` process runner captures stdout as contract WorkerEvents (never `ignore`)
//      and `eln mission status --json` exposes exact literal `workerState` values across
//      working, needs-approval, stalled, done, and failed (cancelled/failed/timeout).
//   Deterministic across seeds 1..5 and `--engine both` (`legacy` and `graph`).
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { Command } from 'commander';
import {
  codexBackend,
  runAgentMission,
  setAgentMissionTimingForTest,
  type AgentMissionDeps,
} from '../../../agent-mission/driver.js';
import {
  createMissionOutStore,
  createProcessAgentRunner,
  registerMissionOutCommand,
  runMissionOutWorker,
} from '../../../agent-mission/mission-out.js';
import {
  appendMissionWorkerEvent,
  readMissionWorkerEvents,
} from '../../../agent-mission/mission-worker-events.js';
import { resolveMissionName } from '../../../agent-mission/mission-name.js';
import { testMissionClaim } from '../../../agent-mission/test-mission-claim.js';
import type { ControlObservation, PtyControlDeps, RunSupervisor } from '../../../autopilot/pty-control-loop.js';
import type { StreamLLMFn } from '../../../autopilot/llm-control-brain.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import { decideInterventionStep } from '../../../self-implement/intervention-step.js';
import type { WorkerEvent } from '../../../worker/contract.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface MissionS5Universe {
  readonly root: string;
  readonly registryDbPath: string;
  readonly workdir: string;
  readonly missionRoot: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<MissionS5Universe>[] = [{
  id: 'MISSION-S5-UNIVERSE',
  title: 'isolated agent-mission + WorkerRegistryStore universe for S5 lifecycle verification',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `mission-s5-${ctx.engine}-s${ctx.seed}`);
    const workdir = join(root, 'worktree');
    const missionRoot = join(root, 'mission-out');
    mkdirSync(workdir, { recursive: true });
    mkdirSync(missionRoot, { recursive: true });
    return {
      root,
      registryDbPath: join(root, 'worker-registry.sqlite'),
      workdir,
      missionRoot,
    };
  },
}];

function makeObservation(step: number, screen: string, state: ControlObservation['state']): ControlObservation {
  return {
    step,
    screen,
    state,
    changed: true,
    intervention: decideInterventionStep({
      screen,
      previous: null,
      stopAfterSameScreens: 2,
      descriptor: { level: 'L3', controlStance: 'owned', draft: 'continue' },
    }),
  };
}

function makeFakePty(id: string, finalScreen: string): PtyHandle {
  return {
    id,
    kind: 'codex',
    nickname: id,
    accessMode: 'auto',
    isAlive: () => true,
    canWrite: () => true,
    drainDelta: () => '',
    renderScreen: async () => finalScreen,
    renderScreenPng: async () => null,
    write: () => {},
    kill: () => {},
  } as unknown as PtyHandle;
}

function makeStubStream(action: 'done' | 'wait'): StreamLLMFn {
  return async (_messages, onChunk) => {
    const payload = JSON.stringify({ action, reason: `scripted-${action}` });
    onChunk(payload, payload);
    return payload;
  };
}

async function runMissionCliJson(stateRoot: string, args: readonly string[]): Promise<Record<string, unknown>> {
  const output: string[] = [];
  const program = new Command();
  program.exitOverride();
  registerMissionOutCommand(program, {
    stateRoot: () => stateRoot,
    emit: () => {},
    write: (chunk) => { output.push(chunk); },
    error: (chunk) => { output.push(chunk); },
  });
  await program.parseAsync(['node', 'eln', 'mission', ...args, '--json']);
  return JSON.parse(output.join('').trim()) as Record<string, unknown>;
}

async function runS5LifecycleScenario(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<MissionS5Universe>('MISSION-S5-UNIVERSE');
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const clockBaseMs = Date.UTC(2026, 11, 1, 0, ctx.seed, 0);
  let tick = 0;
  const registry = new WorkerRegistryStore(env.registryDbPath, () => new Date(clockBaseMs + (tick++) * 1000));
  const restoreTiming = setAgentMissionTimingForTest({ readyQuietMs: 1, pollMs: 1, keystrokeGapMs: 0 });

  try {
    // 1. Canonical name resolution sanity
    const nameCheck = resolveMissionName('agent-mission');
    if (!nameCheck.ok || nameCheck.canonical !== 'agent-mission') {
      return { ok: false, reason: 'canonical name mismatch', diff: JSON.stringify(nameCheck) };
    }

    // 2. Scripted agent-mission PTY registered in WorkerRegistryStore: working -> needs-approval -> working -> done
    const workerId = `agent-mission-${tag}`;
    const ptyEvents: WorkerEvent[] = [];
    const screens = [
      `Codex seed=${ctx.seed} engine=${ctx.engine} working on mission`,
      'Do you trust the files in this workspace? 1. Yes 2. No',
      `MISSION-COMPLETE seed=${ctx.seed} engine=${ctx.engine}`,
    ];
    const scriptedLoop = (async (
      supervisor: RunSupervisor,
      controlDeps: PtyControlDeps,
    ) => {
      const obs1 = makeObservation(1, screens[0]!, 'working');
      const d1 = await supervisor.decide(obs1);
      await controlDeps.onStep?.(obs1, d1);

      const obs2 = makeObservation(2, screens[1]!, 'idle');
      const d2 = await supervisor.decide(obs2);
      await controlDeps.onStep?.(obs2, d2);

      const obs3 = makeObservation(3, screens[2]!, 'working');
      const d3 = await supervisor.decide(obs3);
      await controlDeps.onStep?.(obs3, d3);

      return { termination: { kind: 'success' as const }, steps: 3 };
    }) as unknown as NonNullable<AgentMissionDeps['runControlLoop']>;

    const ptyResult = await runAgentMission({
      mission: `S5 scripted PTY lifecycle (${tag})`,
      repo: env.workdir,
      branch: `s5-${tag}`,
      agent: codexBackend,
      evidence: { kind: 'doc', dirRel: 'docs', glob: /s5/ },
      memory: false,
      enhance: false,
      commit: false,
      screensDir: join(env.root, 'screens-happy'),
    }, {
      createWorktree: (() => ({ path: env.workdir, branch: `s5-${tag}`, base: 'HEAD' })) as never,
      recordWorktreeProvenance: () => {},
      startPty: ((opts) => makeFakePty(opts.id ?? workerId, screens[2]!)) as AgentMissionDeps['startPty'],
      runControlLoop: scriptedLoop,
      controlStream: makeStubStream('done'),
      checkEvidence: () => ({ ok: true, path: join(env.workdir, `s5-${tag}.md`) }),
      emitContextEvent: () => {},
      emitExternalEvent: () => {},
      emitPtyDecision: (() => undefined) as unknown as AgentMissionDeps['emitPtyDecision'],
      emitDecision: (() => {}) as unknown as AgentMissionDeps['emitDecision'],
      workerRegistry: registry,
      workerId,
      emitWorkerEvent: (event) => { ptyEvents.push(event); },
    });

    if (!ptyResult.ok) {
      return { ok: false, reason: 'pty mission failed', diff: `expected ok=true got ${JSON.stringify(ptyResult)}` };
    }

    const workerRow = registry.getWorker(workerId);
    const watchEvents = registry.eventsSince(0).filter((ev) => ev.workerId === workerId);
    const registryStates = watchEvents
      .filter((ev) => ev.type === 'state')
      .map((ev) => `${ev.fromState}->${ev.toState}`);
    const wantRegistryStates = ['working->needs-approval', 'needs-approval->working', 'working->done'];
    const ptyStates = ptyEvents.filter((ev): ev is Extract<WorkerEvent, { kind: 'state' }> => ev.kind === 'state').map((ev) => ev.state);
    const ptyResults = ptyEvents.filter((ev): ev is Extract<WorkerEvent, { kind: 'result' }> => ev.kind === 'result');

    ctx.recorder.event('mission-s5:pty-lifecycle', {
      seed: ctx.seed,
      engine: ctx.engine,
      workerId,
      actualState: workerRow?.actualState ?? null,
      registryStates,
      ptyStates,
      resultEvent: ptyResults.at(-1) ?? null,
      watchTypes: watchEvents.map((ev) => ev.type),
    });

    if (workerRow?.actualState !== 'done') {
      return { ok: false, reason: 'registry final state mismatch', diff: `expected done got ${workerRow?.actualState}` };
    }
    if (registryStates.join(',') !== wantRegistryStates.join(',')) {
      return { ok: false, reason: 'registry state sequence mismatch', diff: `expected ${wantRegistryStates.join(',')} got ${registryStates.join(',')}` };
    }
    if (ptyResults.length !== 1 || ptyResults[0]!.ok !== true) {
      return { ok: false, reason: 'missing terminal result event', diff: JSON.stringify(ptyResults) };
    }

    // 3. Stalled observation + failed terminal via agentMissionResultWorkerView
    const stalledWorkerId = `agent-mission-stalled-${tag}`;
    const stalledEvents: WorkerEvent[] = [];
    const stalledLoop = (async (
      supervisor: RunSupervisor,
      controlDeps: PtyControlDeps,
    ) => {
      const obsStuck = makeObservation(1, `Worker stuck seed=${ctx.seed}`, 'idle');
      const d = await supervisor.decide(obsStuck);
      await controlDeps.onStep?.(obsStuck, d);
      return { termination: { kind: 'stuck' as const, reason: '사람 필요: silent PTY' }, steps: 1 };
    }) as unknown as NonNullable<AgentMissionDeps['runControlLoop']>;
    const stalledResult = await runAgentMission({
      mission: `S5 stalled PTY (${tag})`,
      repo: env.workdir,
      branch: `s5-stalled-${tag}`,
      agent: codexBackend,
      evidence: { kind: 'doc', dirRel: 'docs', glob: /s5/ },
      memory: false,
      enhance: false,
      commit: false,
      screensDir: join(env.root, 'screens-stalled'),
    }, {
      createWorktree: (() => ({ path: env.workdir, branch: `s5-stalled-${tag}`, base: 'HEAD' })) as never,
      recordWorktreeProvenance: () => {},
      startPty: ((opts) => makeFakePty(opts.id ?? stalledWorkerId, 'Worker stuck')) as AgentMissionDeps['startPty'],
      runControlLoop: stalledLoop,
      controlStream: makeStubStream('wait'),
      checkEvidence: () => ({ ok: false, path: null }),
      emitContextEvent: () => {},
      emitExternalEvent: () => {},
      emitPtyDecision: (() => undefined) as unknown as AgentMissionDeps['emitPtyDecision'],
      emitDecision: (() => {}) as unknown as AgentMissionDeps['emitDecision'],
      workerRegistry: registry,
      workerId: stalledWorkerId,
      emitWorkerEvent: (event) => { stalledEvents.push(event); },
    });

    const stalledStates = stalledEvents.filter((ev): ev is Extract<WorkerEvent, { kind: 'state' }> => ev.kind === 'state').map((ev) => ev.state);
    const stalledRow = registry.getWorker(stalledWorkerId);
    if (stalledResult.ok || stalledRow?.actualState !== 'failed' || !stalledStates.includes('stalled')) {
      return {
        ok: false,
        reason: 'stalled observation mismatch',
        diff: `ok=${stalledResult.ok} actual=${stalledRow?.actualState} states=${stalledStates.join(',')}`,
      };
    }

    // 4. mission-out process runner captures stdout (not 'ignore') + `eln mission status --json` workerState literals
    const outStore = createMissionOutStore(env.missionRoot);
    const outPath = join(env.missionRoot, `out-${tag}.tmp`);
    const targetPath = join(env.missionRoot, `out-${tag}.md`);
    const rec = outStore.create({
      agent: 'claude',
      prompt: `S5 process mission (${tag})`,
      cwd: env.workdir,
      outputPath: outPath,
      targetOutputPath: targetPath,
    });

    const initialStatus = await runMissionCliJson(env.missionRoot, ['status', rec.missionId]);
    let observedStdio: unknown;
    const scriptedSpawn = ((_cmd: string, _args: readonly string[], options: { stdio?: unknown }) => {
      observedStdio = options.stdio;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), {
        pid: 41000 + ctx.seed,
        stdout,
        stderr,
        stdin: {
          end: () => {
            stdout.write(`${JSON.stringify({ type: 'tool_use', name: 'Read' })}\n`);
            stdout.write('Do you trust this folder? waiting for approval\n');
            stdout.write(`${JSON.stringify({ type: 'stalled', reason: 'heartbeat missed' })}\n`);
            stdout.write(`progress resumed seed=${ctx.seed}\n`);
            stdout.end();
            stderr.end();
            writeFileSync(outPath, `S5 output seed=${ctx.seed} engine=${ctx.engine}\n`);
            queueMicrotask(() => child.emit('close', 0));
          },
        },
      });
      return child;
    }) as unknown as typeof spawn;

    writeSyntheticMissionLease(env.missionRoot, 'claude');
    await runMissionOutWorker(env.missionRoot, rec.missionId, createProcessAgentRunner(env.missionRoot, scriptedSpawn), testMissionClaim);

    const capturedEvents = readMissionWorkerEvents(env.missionRoot, rec.missionId).map((row) => row.event);
    const doneStatus = await runMissionCliJson(env.missionRoot, ['status', rec.missionId]);

    // Check live needs-approval and stalled workerState literals via `eln mission status --json`
    const liveRec = outStore.create({
      agent: 'codex',
      prompt: `S5 live status literals (${tag})`,
      cwd: env.workdir,
      outputPath: join(env.missionRoot, `live-${tag}.tmp`),
      targetOutputPath: join(env.missionRoot, `live-${tag}.md`),
    });
    appendMissionWorkerEvent(env.missionRoot, liveRec.missionId, { kind: 'state', state: 'needs-approval', message: 'trust prompt' });
    const approvalStatus = await runMissionCliJson(env.missionRoot, ['status', liveRec.missionId]);
    appendMissionWorkerEvent(env.missionRoot, liveRec.missionId, { kind: 'state', state: 'stalled', message: 'no output' });
    const stalledStatus = await runMissionCliJson(env.missionRoot, ['status', liveRec.missionId]);
    await outStore.cancel(liveRec.missionId);
    const cancelledStatus = await runMissionCliJson(env.missionRoot, ['status', liveRec.missionId]);

    ctx.recorder.event('mission-s5:status-json', {
      seed: ctx.seed,
      engine: ctx.engine,
      observedStdio,
      capturedEventKinds: capturedEvents.map((ev) => ev.kind),
      capturedStates: capturedEvents.filter((ev): ev is Extract<WorkerEvent, { kind: 'state' }> => ev.kind === 'state').map((ev) => ev.state),
      statusLiterals: {
        initial: initialStatus.workerState,
        approval: approvalStatus.workerState,
        stalled: stalledStatus.workerState,
        done: doneStatus.workerState,
        cancelled: cancelledStatus.workerState,
      },
    });

    if (JSON.stringify(observedStdio) !== JSON.stringify(['pipe', 'pipe', 'pipe'])) {
      return { ok: false, reason: 'mission-out stdout still ignored', diff: `stdio=${JSON.stringify(observedStdio)}` };
    }
    const capturedStates = capturedEvents
      .filter((ev): ev is Extract<WorkerEvent, { kind: 'state' }> => ev.kind === 'state')
      .map((ev) => ev.state);
    if (!capturedEvents.some((ev) => ev.kind === 'output' && ev.stream === 'stdout')
      || !capturedStates.includes('needs-approval')
      || !capturedStates.includes('stalled')
      || capturedStates.at(-1) !== 'done') {
      return { ok: false, reason: 'stdout contract events incomplete', diff: `states=${capturedStates.join(',')}` };
    }
    const ws = (row: Record<string, unknown>) => (row.workerState as { state?: string; reason?: string } | undefined);
    if (ws(initialStatus)?.state !== 'working'
      || ws(approvalStatus)?.state !== 'needs-approval'
      || ws(stalledStatus)?.state !== 'stalled'
      || ws(doneStatus)?.state !== 'done'
      || ws(cancelledStatus)?.state !== 'failed'
      || ws(cancelledStatus)?.reason !== 'cancelled') {
      return {
        ok: false,
        reason: 'status JSON workerState literal mismatch',
        diff: JSON.stringify({
          initial: initialStatus.workerState,
          approval: approvalStatus.workerState,
          stalled: stalledStatus.workerState,
          done: doneStatus.workerState,
          cancelled: cancelledStatus.workerState,
        }),
      };
    }

    return { ok: true };
  } finally {
    restoreTiming();
    registry.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORKER-S5-MISSION-LIFECYCLE',
    title: 'agent-mission PTY registers in WorkerRegistryStore (working->needs-approval->done) & mission-out stdout/status contract events',
    devices: ['MISSION-S5-UNIVERSE'],
    run: runS5LifecycleScenario,
  },
];
