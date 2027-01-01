import { writeSyntheticMissionLease } from '../ux-sim/sim-world/worker/mission-env-lease.js';
import { afterEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { Command } from 'commander';
import {
  codexBackend,
  runAgentMission,
  setAgentMissionTimingForTest,
  type AgentMissionDeps,
} from './driver.js';
import {
  createMissionOutStore,
  createProcessAgentRunner,
  registerMissionOutCommand,
  runMissionOutWorker,
} from './mission-out.js';
import {
  appendMissionWorkerEvent,
  parseMissionStreamWorkerEvents,
  readMissionWorkerEvents,
} from './mission-worker-events.js';
import type { ControlObservation, PtyControlDeps, RunSupervisor } from '../autopilot/pty-control-loop.js';
import type { StreamLLMFn } from '../autopilot/llm-control-brain.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { PtyHandle } from '../pty-shell/registry.js';
import { decideInterventionStep } from '../self-implement/intervention-step.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import type { WorkerEvent } from '../worker/contract.js';
import { useSignedInCodexAccount } from './codex-account.fixture.js';
import { testMissionClaim } from './test-mission-claim.js';

useSignedInCodexAccount();

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const makeRoot = (prefix = 'mission-name-one-'): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
};

async function runStatusJson(stateRoot: string, missionId: string): Promise<Record<string, unknown>> {
  const lines: string[] = [];
  const program = new Command();
  program.exitOverride();
  registerMissionOutCommand(program, {
    stateRoot: () => stateRoot,
    emit: () => {},
    write: (s) => { lines.push(s); },
    error: (s) => { lines.push(s); },
  });
  await program.parseAsync(['node', 'eln', 'mission', 'status', missionId, '--json']);
  return JSON.parse(lines.join('').trim()) as Record<string, unknown>;
}

function makeObs(step: number, screen: string, state: ControlObservation['state']): ControlObservation {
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

function makeFakePty(id: string, screen: string): PtyHandle {
  return {
    id,
    kind: 'codex',
    nickname: id,
    accessMode: 'auto',
    isAlive: () => true,
    canWrite: () => true,
    drainDelta: () => '',
    renderScreen: async () => screen,
    renderScreenPng: async () => null,
    write: () => {},
    kill: () => {},
  } as unknown as PtyHandle;
}

const doneStream: StreamLLMFn = async (_messages, onChunk) => {
  const body = JSON.stringify({ action: 'done', reason: 'verified' });
  onChunk(body, body);
  return body;
};

test('mission-out process runner pipes stdout into redacted contract WorkerEvents (never drops stdout)', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const outPath = join(root, 'out.tmp');
  const targetPath = join(root, 'out.md');
  const rec = store.create({
    agent: 'claude',
    prompt: 'inspect stdout contract',
    cwd: root,
    outputPath: outPath,
    targetOutputPath: targetPath,
  });

  let capturedStdio: unknown;
  const fakeSpawn = ((_cmd: string, _args: readonly string[], options: { stdio?: unknown }) => {
    capturedStdio = options.stdio;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      pid: 31337,
      stdout,
      stderr,
      stdin: {
        end: () => {
          stdout.write(`${JSON.stringify({ type: 'tool_use', name: 'Bash' })}\n`);
          stdout.write('Do you trust this folder? permission required\n');
          stdout.write('token=sk-testsecretvalue1234567890 resumed work\n');
          stdout.write(`${JSON.stringify({ type: 'stalled', reason: 'heartbeat missed' })}\n`);
          stdout.write('final line without trailing newline');
          stdout.end();
          stderr.end();
          writeFileSync(outPath, 'mission final artifact\n');
          queueMicrotask(() => child.emit('close', 0));
        },
      },
    });
    return child;
  }) as unknown as typeof spawn;

  writeSyntheticMissionLease(root, 'claude');
  await runMissionOutWorker(root, rec.missionId, createProcessAgentRunner(root, fakeSpawn), testMissionClaim);

  expect(capturedStdio).toEqual(['pipe', 'pipe', 'pipe']);
  const events = readMissionWorkerEvents(root, rec.missionId).map((row) => row.event);
  const states = events.filter((e): e is Extract<WorkerEvent, { kind: 'state' }> => e.kind === 'state').map((e) => e.state);
  const outputs = events.filter((e): e is Extract<WorkerEvent, { kind: 'output' }> => e.kind === 'output');
  const tools = events.filter((e): e is Extract<WorkerEvent, { kind: 'tool' }> => e.kind === 'tool');
  const results = events.filter((e): e is Extract<WorkerEvent, { kind: 'result' }> => e.kind === 'result');

  expect(tools).toEqual([{ kind: 'tool', name: 'Bash', phase: 'start' }]);
  expect(states).toEqual(['working', 'needs-approval', 'working', 'stalled', 'working', 'done']);
  expect(outputs.some((o) => o.stream === 'stdout' && o.text.includes('final line without trailing newline'))).toBe(true);
  expect(outputs.some((o) => o.text.includes('sk-testsecretvalue1234567890'))).toBe(false);
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ kind: 'result', ok: true, artifacts: [{ path: targetPath }] });
  expect(results[0]?.artifacts?.[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(parseMissionStreamWorkerEvents('', 'stdout')).toEqual([]);
});

test('driver emits working -> needs-approval -> working -> done and agentMissionResultWorkerView to WorkerRegistryStore', async () => {
  const root = makeRoot();
  const registry = new WorkerRegistryStore(join(root, 'worker-registry.sqlite'));
  const restore = setAgentMissionTimingForTest({ readyQuietMs: 1, pollMs: 1, keystrokeGapMs: 0 });
  const events: WorkerEvent[] = [];

  try {
    const workerId = 'agent-mission-pty-1';
    const result = await runAgentMission({
      mission: 'Verify PTY worker lifecycle',
      repo: root,
      branch: 'pty-lifecycle',
      agent: codexBackend,
      evidence: { kind: 'doc', dirRel: 'docs', glob: /done/ },
      memory: false,
      enhance: false,
      commit: false,
      screensDir: join(root, 'screens'),
    }, {
      createWorktree: (() => ({ path: root, branch: 'pty-lifecycle', base: 'HEAD' })) as never,
      recordWorktreeProvenance: () => {},
      startPty: ((opts) => makeFakePty(opts.id ?? workerId, 'MISSION-COMPLETE')) as AgentMissionDeps['startPty'],
      controlStream: doneStream,
      runControlLoop: (async (supervisor: RunSupervisor, controlDeps: PtyControlDeps) => {
        const obs1 = makeObs(1, 'Codex working on step 1', 'working');
        await controlDeps.onStep?.(obs1, await supervisor.decide(obs1));
        const obs2 = makeObs(2, 'Do you trust the files in this workspace? 1. Yes 2. No', 'idle');
        await controlDeps.onStep?.(obs2, await supervisor.decide(obs2));
        const obs3 = makeObs(3, 'MISSION-COMPLETE', 'working');
        await controlDeps.onStep?.(obs3, await supervisor.decide(obs3));
        return { termination: { kind: 'success' as const }, steps: 3 };
      }) as unknown as NonNullable<AgentMissionDeps['runControlLoop']>,
      checkEvidence: () => ({ ok: true, path: join(root, 'done.md') }),
      emitContextEvent: () => {},
      emitExternalEvent: () => {},
      emitPtyDecision: (() => undefined) as unknown as AgentMissionDeps['emitPtyDecision'],
      emitDecision: (() => {}) as unknown as AgentMissionDeps['emitDecision'],
      workerRegistry: registry,
      workerId,
      emitWorkerEvent: (ev) => { events.push(ev); },
    });

    expect(result.ok).toBe(true);
    expect(registry.getWorker(workerId)?.actualState).toBe('done');
    const stateEvents = events.filter((e): e is Extract<WorkerEvent, { kind: 'state' }> => e.kind === 'state').map((e) => e.state);
    expect(stateEvents).toEqual(['working', 'needs-approval', 'working', 'done']);
    const watchTransitions = registry.eventsSince(0)
      .filter((ev) => ev.workerId === workerId && ev.type === 'state')
      .map((ev) => `${ev.fromState}->${ev.toState}`);
    expect(watchTransitions).toEqual(['working->needs-approval', 'needs-approval->working', 'working->done']);
    const resultEvents = events.filter((e): e is Extract<WorkerEvent, { kind: 'result' }> => e.kind === 'result');
    expect(resultEvents).toHaveLength(1);
    expect(resultEvents[0]).toMatchObject({ kind: 'result', ok: true, summary: '완료(증거)', artifacts: [{ path: join(root, 'done.md') }] });
    expect(resultEvents[0]?.artifacts?.[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Failure path: stalled observation -> terminal failed via agentMissionResultWorkerView
    const failWorkerId = 'agent-mission-pty-fail';
    const failEvents: WorkerEvent[] = [];
    const failRes = await runAgentMission({
      mission: 'Stalled mission',
      repo: root,
      branch: 'pty-stalled',
      agent: codexBackend,
      evidence: { kind: 'doc', dirRel: 'docs', glob: /done/ },
      memory: false,
      enhance: false,
      commit: false,
      screensDir: join(root, 'screens-fail'),
    }, {
      createWorktree: (() => ({ path: root, branch: 'pty-stalled', base: 'HEAD' })) as never,
      recordWorktreeProvenance: () => {},
      startPty: ((opts) => makeFakePty(opts.id ?? failWorkerId, 'Worker stuck')) as AgentMissionDeps['startPty'],
      controlStream: doneStream,
      runControlLoop: (async (supervisor: RunSupervisor, controlDeps: PtyControlDeps) => {
        const obs = makeObs(1, 'Worker stuck', 'idle');
        await controlDeps.onStep?.(obs, await supervisor.decide(obs));
        return { termination: { kind: 'stuck' as const, reason: '사람 필요: stalled' }, steps: 1 };
      }) as unknown as NonNullable<AgentMissionDeps['runControlLoop']>,
      checkEvidence: () => ({ ok: false, path: null }),
      emitContextEvent: () => {},
      emitExternalEvent: () => {},
      emitPtyDecision: (() => undefined) as unknown as AgentMissionDeps['emitPtyDecision'],
      emitDecision: (() => {}) as unknown as AgentMissionDeps['emitDecision'],
      workerRegistry: registry,
      workerId: failWorkerId,
      emitWorkerEvent: (ev) => { failEvents.push(ev); },
    });

    expect(failRes.ok).toBe(false);
    expect(registry.getWorker(failWorkerId)?.actualState).toBe('failed');
    expect(failEvents.filter((e): e is Extract<WorkerEvent, { kind: 'state' }> => e.kind === 'state').map((e) => e.state))
      .toEqual(['working', 'stalled', 'failed']);
    expect(failEvents.filter((e) => e.kind === 'result')).toEqual([
      { kind: 'result', ok: false, summary: '사람 필요: stalled' },
    ]);
  } finally {
    restore();
    registry.close();
  }
});

test('eln mission status --json exposes literal workerState across all lifecycle states', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const mk = (tag: string) => store.create({
    agent: 'codex',
    prompt: `status-${tag}`,
    cwd: root,
    outputPath: join(root, `${tag}.tmp`),
    targetOutputPath: join(root, `${tag}.md`),
  });

  // 1. working -> needs-approval -> stalled -> working -> done
  const r1 = mk('live');
  expect((await runStatusJson(root, r1.missionId)).workerState).toEqual({ state: 'working' });
  appendMissionWorkerEvent(root, r1.missionId, { kind: 'state', state: 'needs-approval', message: 'trust folder' });
  expect((await runStatusJson(root, r1.missionId)).workerState).toEqual({ state: 'needs-approval', reason: 'trust folder' });
  appendMissionWorkerEvent(root, r1.missionId, { kind: 'state', state: 'stalled', message: 'no output' });
  expect((await runStatusJson(root, r1.missionId)).workerState).toEqual({ state: 'stalled', reason: 'no output' });
  appendMissionWorkerEvent(root, r1.missionId, { kind: 'state', state: 'working' });
  expect((await runStatusJson(root, r1.missionId)).workerState).toEqual({ state: 'working' });
  writeFileSync(r1.outputPath, 'done output\n');
  await store.complete(r1.missionId);
  expect(await runStatusJson(root, r1.missionId)).toMatchObject({ status: 'done', workerState: { state: 'done' } });

  // 2. stale lock on running mission surfaces stalled
  const rStale = mk('stale');
  const lockPath = join(root, 'agent-missions', `${rStale.missionId}.replies.jsonl.lock`);
  writeFileSync(lockPath, '2147483647\n');
  const epoch = new Date(0);
  utimesSync(lockPath, epoch, epoch);
  expect((await runStatusJson(root, rStale.missionId)).workerState).toEqual({ state: 'stalled', reason: 'lock-stale' });

  // 3. cancelled / failed / timeout terminal literals
  const rCancel = mk('cancel');
  await store.cancel(rCancel.missionId);
  expect((await runStatusJson(root, rCancel.missionId)).workerState).toEqual({ state: 'failed', reason: 'cancelled' });

  const rFail = mk('fail');
  await store.finish(rFail.missionId, { status: 'failed', error: 'boom' });
  expect((await runStatusJson(root, rFail.missionId)).workerState).toEqual({ state: 'failed', reason: 'failed' });

  const rTimeout = mk('timeout');
  await store.finish(rTimeout.missionId, { status: 'timeout', error: 'timed out' });
  expect((await runStatusJson(root, rTimeout.missionId)).workerState).toEqual({ state: 'failed', reason: 'timeout' });
});

test('S5 sim-world WORKER-S5-MISSION-LIFECYCLE passes for seeds 1..5 across --engine both', async () => {
  const stateRoot = makeRoot('sim-s5-');
  for (const seed of [1, 2, 3, 4, 5]) {
    const summary = await runSimWorlds({
      worldId: 'worker',
      seed,
      engine: 'both',
      only: 'WORKER-S5-MISSION-LIFECYCLE',
      expectBaseFile: null,
      stateRoot,
      runId: `s5-seed-${seed}`,
      isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
      'WORKER-S5-MISSION-LIFECYCLE@legacy:pass',
      'WORKER-S5-MISSION-LIFECYCLE@graph:pass',
    ]);
    // Verify recorded S5 scene output exists for both engines
    for (const engine of ['legacy', 'graph'] as const) {
      const eventsLog = readFileSync(
        join(stateRoot, 'sim-world', `s5-seed-${seed}`, `WORKER-S5-MISSION-LIFECYCLE@${engine}`, 'events.jsonl'),
        'utf8',
      );
      expect(eventsLog).toContain('mission-s5:pty-lifecycle');
      expect(eventsLog).toContain('working->needs-approval');
      expect(eventsLog).toContain('working->done');
      expect(eventsLog).toContain('mission-s5:status-json');
    }
  }
}, 30_000); // Source: device.test.ts inline sim-world timeout budget for loaded gate host.

test('claude stream-json nested tool_use / tool_result become tool start / end (the raw line stays an output event)', () => {
  const start = '{"type":"assistant","message":{"content":[{"type":"text","text":"writing"},{"type":"tool_use","id":"t1","name":"Write","input":{}}]}}';
  const end = '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}';
  const text = '{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}';
  expect(parseMissionStreamWorkerEvents(start, 'stdout').map((e) => (e.kind === 'tool' ? `tool:${e.name}:${e.phase}` : e.kind))).toEqual(['tool:Write:start', 'output']);
  expect(parseMissionStreamWorkerEvents(end, 'stdout').map((e) => (e.kind === 'tool' ? `tool:${e.name}:${e.phase}` : e.kind))).toEqual(['tool:tool:end', 'output']);
  expect(parseMissionStreamWorkerEvents(text, 'stdout').map((e) => e.kind)).toEqual(['output']);
});
