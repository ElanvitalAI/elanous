// E4 + S-C simulation tests for AGENT-AS-WORKER (WORKER-UNIFY §6-5 · 0.4.4 P1).
// Verifies real dispatchAgent + dispatchAgentOutput + WorkerRegistryStore + UnifiedWorkerRegistry
// + (a) LOOP-AGENT-SCALE-OUT leased capsules through ONE spawn door (zero network, fake LLM only).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchAgentOutput } from '../../agent/agent-output-tool.js';
import { globalAgentRegistry } from '../../agent/registry.js';
import type { AgentDefinition } from '../../agent/types.js';
import { createUnifiedWorkerRegistry } from '../../els/worker-registry.js';
import { createChildTabs } from '../../els/child-tabs.js';
import { wireElsChildProducer } from '../../els/child-producer.js';
import { processStartStamp } from '../../els/peer-seat.js';
import { dispatchChild, startElsServer } from '../../els/server.js';
import { getAgentEventEmitter, wireAgentChildEvents } from '../../agent-events/emit.js';
import { ScaleOutExecutor } from '../../kit/loop-scale-out/index.js';
import { bindSubagentOverflow } from '../../worker/subagent-overflow.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import type { LLMProvider, LLMStreamEvent } from '../../llm.js';
import { dispatchAgent } from '../../skills/tools/agent.js';
import { setTestStateRoot } from '../paths.js';
import {
  AgentWorkerBridge,
  ensureDefaultAgentWorkerBridge,
  formatCapsuleLeaseKey,
  setActiveAgentWorkerBridge,
} from './agent-worker.js';
import { WorkerRegistryStore } from './store.js';

const tempDirs: string[] = [];
const openStores: WorkerRegistryStore[] = [];

function createTestEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-as-worker-e4-'));
  tempDirs.push(dir);
  let clockMs = Date.parse('2026-12-01T03:00:00.000Z');
  const now = () => new Date(clockMs);
  const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
  openStores.push(store);
  const tabs = createUnifiedWorkerRegistry({ store, now, autoRegisterHosts: true });
  const bridge = new AgentWorkerBridge({ store, tabs, now });
  return {
    dir,
    store,
    tabs,
    bridge,
    advanceMs: (ms: number) => { clockMs += ms; },
  };
}

const TEST_DEF: AgentDefinition = {
  name: 'worker-probe',
  description: 'Isolated test subagent definition',
  systemPrompt: 'Respond tersely.',
};

function immediateProvider(replyText: string): LLMProvider {
  const p: LLMProvider = {
    name: 'fake-immediate',
    defaultModel: 'fake-model',
    available: () => true,
    async *streamChat(): AsyncGenerator<LLMStreamEvent> {
      yield { type: 'text', delta: replyText };
    },
    async *chat() {
      yield replyText;
    },
  };
  return p;
}

function controlledProvider(replyText: string) {
  let releaseFn: (() => void) | null = null;
  let startedFn: (() => void) | null = null;
  const started = new Promise<void>((resolve) => { startedFn = resolve; });
  const gate = new Promise<void>((resolve) => { releaseFn = resolve; });
  const provider: LLMProvider = {
    name: 'fake-controlled',
    defaultModel: 'fake-model',
    available: () => true,
    async *streamChat(_messages, opts): AsyncGenerator<LLMStreamEvent> {
      startedFn?.();
      await new Promise<void>((resolve, reject) => {
        if (opts?.signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        const onAbort = () => reject(new Error('aborted'));
        opts?.signal?.addEventListener('abort', onAbort, { once: true });
        void gate.then(() => {
          opts?.signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
      yield { type: 'text', delta: replyText };
    },
    async *chat() {
      yield replyText;
    },
  };
  return {
    provider,
    started,
    release: () => releaseFn?.(),
  };
}

let inheritedSubagentDepth: string | undefined;
beforeEach(() => {
  inheritedSubagentDepth = process.env.ELANOUS_SUBAGENT_DEPTH;
  delete process.env.ELANOUS_SUBAGENT_DEPTH;
});

afterEach(() => {
  if (inheritedSubagentDepth === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
  else process.env.ELANOUS_SUBAGENT_DEPTH = inheritedSubagentDepth;
  setActiveAgentWorkerBridge(null);
  setTestStateRoot(null);
  while (openStores.length > 0) {
    try { openStores.pop()!.close(); } catch { /* ignore */ }
  }
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('AGENT-AS-WORKER (WORKER-UNIFY §6-5)', () => {
  test('foreground Agent spawn registers 1 inline-agent worker row (parent=turn, fanout=session) and emits contract output/result events', async () => {
    const { store, bridge } = createTestEnv();

    const res = await dispatchAgent(
      { description: 'inspect module', prompt: 'check one file', subagent_type: 'worker-probe' },
      {
        provider: immediateProvider('FG_DELIVERABLE_OK'),
        resolveAgentDef: () => TEST_DEF,
        parentTurnId: 'turn-fg-01',
        parentSessionId: 'sess-fg-01',
        awaitResult: true,
        workerBridge: bridge,
      },
    );

    expect(res.output).toContain('FG_DELIVERABLE_OK');
    const row = store.getWorker(res.taskId);
    expect(row).toBeDefined();
    expect(row!.kind).toBe('inline-agent');
    expect(row!.parent).toBe('turn-fg-01');
    expect(row!.fanout).toBe('sess-fg-01');
    expect(row!.role).toBe('child');
    expect(row!.actualState).toBe('done');

    const events = bridge.listContractEvents(res.taskId).map((r) => r.event);
    expect(events.some((e) => e.kind === 'state' && e.state === 'working')).toBe(true);
    expect(events.some((e) => e.kind === 'output' && e.stream === 'stdout' && e.text.includes('FG_DELIVERABLE_OK'))).toBe(true);
    expect(events.some((e) => e.kind === 'result' && e.ok === true)).toBe(true);

    const watchTypes = store.eventsSince(0).filter((w) => w.workerId === res.taskId).map((w) => w.type);
    expect(watchTypes).toContain('registered');
    expect(watchTypes).toContain('output');
    expect(watchTypes).toContain('result');
  });

  test('background Agent spawn registers pane-agent worker + els child tab, and AgentOutput emits canonical contract output event', async () => {
    const { store, tabs, bridge } = createTestEnv();
    const ctrl = controlledProvider('BG_ANSWER_READY');

    const spawnRes = await dispatchAgent(
      { description: 'bg audit', prompt: 'run background audit', subagent_type: 'worker-probe', run_in_background: true },
      {
        provider: ctrl.provider,
        resolveAgentDef: () => TEST_DEF,
        parentTurnId: 'turn-bg-01',
        parentSessionId: 'sess-bg-01',
        workerBridge: bridge,
      },
    );

    expect(spawnRes.background).toBe(true);
    await ctrl.started;

    const row = store.getWorker(spawnRes.taskId);
    expect(row).toBeDefined();
    expect(row!.kind).toBe('pane-agent');
    expect(row!.parent).toBe('turn-bg-01');
    expect(row!.fanout).toBe('sess-bg-01');
    expect(row!.paneId).toBe(`els-tab:${spawnRes.taskId}`);
    expect(row!.actualState).toBe('working');

    const childTabs = bridge.listElsChildTabs({ parent: 'turn-bg-01' });
    expect(childTabs.length).toBe(1);
    expect(childTabs[0]!.paneId).toBe(`els-tab:${spawnRes.taskId}`);
    expect(childTabs[0]!.badge.state).toBe('working');
    expect(childTabs[0]!.badge.label).toBe('[▶ working]');
    expect(tabs.list().some((t) => t.id === spawnRes.taskId)).toBe(true);

    ctrl.release();
    const outRes = await dispatchAgentOutput(
      { taskId: spawnRes.taskId, block: true, timeoutMs: 5_000 },
      { registry: globalAgentRegistry, workerBridge: bridge },
    );

    expect(outRes.retrievalStatus).toBe('success');
    expect(outRes.state).toBe('done');
    expect(outRes.text).toBe('BG_ANSWER_READY');
    expect(outRes.contractEvent).toEqual({
      kind: 'output',
      stream: 'stdout',
      text: 'BG_ANSWER_READY',
    });

    const contractEvents = bridge.listContractEvents(spawnRes.taskId).map((r) => r.event);
    expect(contractEvents.some((e) => e.kind === 'output' && e.text === 'BG_ANSWER_READY')).toBe(true);
    expect(contractEvents.some((e) => e.kind === 'result' && e.ok === true)).toBe(true);
    expect(store.getWorker(spawnRes.taskId)!.actualState).toBe('done');
  });

  test('S-C: TUI chat spawns 3 background children -> 3 els child tabs -> stopping child #2 leaves siblings #1 & #3 running to completion', async () => {
    const { store, tabs, bridge } = createTestEnv();
    const c1 = controlledProvider('SC_CHILD_1_DONE');
    const c2 = controlledProvider('SC_CHILD_2_SHOULD_ABORT');
    const c3 = controlledProvider('SC_CHILD_3_DONE');

    const [r1, r2, r3] = await Promise.all([
      dispatchAgent(
        { description: 'file-1 research', prompt: 'inspect file 1', subagent_type: 'worker-probe', run_in_background: true },
        { provider: c1.provider, resolveAgentDef: () => TEST_DEF, parentTurnId: 'turn-w0', parentSessionId: 'sess-sc', workerBridge: bridge },
      ),
      dispatchAgent(
        { description: 'file-2 research', prompt: 'inspect file 2', subagent_type: 'worker-probe', run_in_background: true },
        { provider: c2.provider, resolveAgentDef: () => TEST_DEF, parentTurnId: 'turn-w0', parentSessionId: 'sess-sc', workerBridge: bridge },
      ),
      dispatchAgent(
        { description: 'file-3 research', prompt: 'inspect file 3', subagent_type: 'worker-probe', run_in_background: true },
        { provider: c3.provider, resolveAgentDef: () => TEST_DEF, parentTurnId: 'turn-w0', parentSessionId: 'sess-sc', workerBridge: bridge },
      ),
    ]);

    await Promise.all([c1.started, c2.started, c3.started]);

    // 3 children -> 3 els child tabs all working
    const initialTabs = bridge.listElsChildTabs({ parent: 'turn-w0' });
    expect(initialTabs.length).toBe(3);
    expect(initialTabs.every((t) => t.state === 'working' && t.badge.state === 'working')).toBe(true);
    expect(tabs.list().filter((t) => [r1.taskId, r2.taskId, r3.taskId].includes(t.id)).length).toBe(3);

    // Stop child #2 independently from its tab
    const stopRes = bridge.stopWorker(r2.taskId, 'user-stopped-w2', { requesterOwner: 'sess-sc' });
    expect(stopRes.stopped).toBe(true);
    expect(stopRes.workerId).toBe(r2.taskId);
    expect(stopRes.siblingsRunning).toBe(2);
    expect(store.getWorker(r2.taskId)!.actualState).toBe('failed');
    expect(store.getWorker(r1.taskId)!.actualState).toBe('working');
    expect(store.getWorker(r3.taskId)!.actualState).toBe('working');

    // Siblings #1 and #3 keep running and finish done
    c1.release();
    c3.release();
    const [out1, out3] = await Promise.all([
      dispatchAgentOutput({ taskId: r1.taskId, block: true, timeoutMs: 5_000 }, { registry: globalAgentRegistry, workerBridge: bridge }),
      dispatchAgentOutput({ taskId: r3.taskId, block: true, timeoutMs: 5_000 }, { registry: globalAgentRegistry, workerBridge: bridge }),
    ]);

    expect(out1.state).toBe('done');
    expect(out1.text).toBe('SC_CHILD_1_DONE');
    expect(out3.state).toBe('done');
    expect(out3.text).toBe('SC_CHILD_3_DONE');
    expect(store.getWorker(r1.taskId)!.actualState).toBe('done');
    expect(store.getWorker(r3.taskId)!.actualState).toBe('done');

    const r2Events = bridge.listContractEvents(r2.taskId).map((e) => e.event);
    expect(r2Events.some((e) => e.kind === 'result' && e.ok === false)).toBe(true);
  });

  test('contact point (a) LOOP-AGENT-SCALE-OUT: leased capsule registers via same spawn door with lease key = cell+head and blocks duplicate lease', () => {
    const { store, bridge } = createTestEnv();
    store.upsertHost({ name: 'sim-worker-1', elsEndpoint: 'http://127.0.0.1:4100', heartbeatTtlMs: 60_000 });

    const leaseKey = formatCapsuleLeaseKey('AGENT-AS-WORKER', 'abc123def456');
    expect(leaseKey).toBe('AGENT-AS-WORKER@abc123def456');

    const spawned = bridge.spawnLeasedCapsule({
      agentId: 'judge-butler',
      cellId: 'AGENT-AS-WORKER',
      head: 'abc123def456',
      goal: 'judge:AGENT-AS-WORKER@abc123def456',
      capsuleId: 'judge-butler-cap-1',
      host: 'sim-worker-1',
    });

    expect(spawned.row.id).toBe(leaseKey);
    expect(spawned.row.kind).toBe('pane-agent');
    expect(spawned.row.parent).toBe('judge-butler');
    expect(spawned.row.owner).toBe('judge-butler-cap-1');
    expect(spawned.row.paneId).toBe('els-tab:judge-butler-cap-1');
    expect(spawned.row.eventId).toBe(`lease:${leaseKey}`);
    expect(bridge.listElsChildTabs({ parent: 'judge-butler' }).length).toBe(1);

    // Second concurrent capsule with a different owner for the same cell+head lease key is refused fail-closed
    expect(() => bridge.spawnLeasedCapsule({
      agentId: 'judge-butler',
      cellId: 'AGENT-AS-WORKER',
      head: 'abc123def456',
      goal: 'judge:AGENT-AS-WORKER@abc123def456',
      capsuleId: 'judge-butler-cap-2',
      host: 'sim-worker-1',
    })).toThrow(/already registered/);

    // Verify ScaleOutExecutor itself spawns through the shared AgentWorkerBridge
    const executor = new ScaleOutExecutor({
      agentId: 'review-loop',
      policy: {
        queueAgeTargetMin: 2,
        maxParallel: 4,
        perHost: 2,
        shardBy: 'cell+head',
        leaseTtlMin: 15,
      },
      registry: store,
      now: () => Date.parse('2026-12-01T03:00:00.000Z'),
    });
    executor.enqueue([{
      id: 'item-1',
      kind: 'judge-candidate',
      cell: 'CELL-LEASE-1',
      head: '112233445566',
      enqueuedAtMs: Date.parse('2026-12-01T02:55:00.000Z'),
      estDurationMs: 10_000,
      estCostUsd: 0.01,
    }]);
    const leased = executor.dispatchTick({
      hosts: [{ name: 'sim-worker-1', freeSlots: 2, healthy: true }],
      budgetGate: { authorize: () => ({ ok: true }) },
      nowMs: Date.parse('2026-12-01T03:00:00.000Z'),
    });
    expect(leased.length).toBe(1);
    const execRow = store.getWorker(leased[0]!.workerId);
    expect(execRow).toBeDefined();
    expect(execRow!.kind).toBe('pane-agent');
    expect(execRow!.parent).toBe('review-loop');
  });

  test('fail-closed boundaries: unknown stop, wrong-owner stop, late completion after terminal, and foreground->background tab promotion', () => {
    const { store, bridge } = createTestEnv();

    expect(bridge.stopWorker('missing-worker')).toEqual({
      stopped: false,
      workerId: 'missing-worker',
      reason: 'not-found',
      siblingsRunning: 0,
    });

    const spawned = bridge.spawnWorker({
      workerId: 'inline-fg-promote',
      kind: 'inline-agent',
      goal: 'long inline task',
      parent: 'turn-p1',
      fanout: 'sess-p1',
      owner: 'sess-p1',
      background: false,
    });
    expect(spawned.paneId).toBeNull();
    expect(bridge.listElsChildTabs({ parent: 'turn-p1' }).length).toBe(0);

    // Wrong owner cannot stop this worker
    const denied = bridge.stopWorker('inline-fg-promote', 'unauthorized', { requesterOwner: 'sess-other' });
    expect(denied.stopped).toBe(false);
    expect(denied.reason).toBe('not-owner');
    expect(store.getWorker('inline-fg-promote')!.actualState).toBe('working');

    // Sync-cap detach promotes inline-agent to background els child tab
    const promotedPane = bridge.promoteToBackgroundTab('inline-fg-promote');
    expect(promotedPane).toBe('els-tab:inline-fg-promote');
    expect(bridge.listElsChildTabs({ parent: 'turn-p1' }).length).toBe(1);

    // Terminal completion is idempotent — late completion cannot overwrite done -> failed
    const firstDone = bridge.recordCompletion('inline-fg-promote', { state: 'done', summary: 'CLEAN_OK' });
    expect(firstDone).not.toBeNull();
    const lateDup = bridge.recordCompletion('inline-fg-promote', { state: 'error', error: 'LATE_ERR' });
    expect(lateDup).toBeNull();
    expect(store.getWorker('inline-fg-promote')!.actualState).toBe('done');
  });

  test('default production wiring: dispatchAgent lazily opens worker-registry.sqlite and projects background els child tab', async () => {
    const isoRoot = mkdtempSync(join(tmpdir(), 'agent-as-worker-default-'));
    tempDirs.push(isoRoot);
    setTestStateRoot(isoRoot);
    setActiveAgentWorkerBridge(null);

    const openedTabs: string[] = [];
    const childTabs = createChildTabs({
      tabAfterMs: 60_000,
      closeDelayMs: 60_000,
      core: {
        openVirtual: (input) => { openedTabs.push(input.title); return { exitCode: 0, message: JSON.stringify({ pane: 'vp-default-1' }) }; },
        patchVirtual: () => ({ exitCode: 0, message: 'ok' }),
        closeVirtual: () => ({ exitCode: 0, message: 'ok' }),
      },
    });
    const elsProducer = wireElsChildProducer({
      registry: globalAgentRegistry,
      ws: 'OP',
      socketPath: '/unused',
      request: async (_sock, req) => req.op === 'child' ? dispatchChild(childTabs, req) : { exitCode: 2, message: 'no' },
    });

    const controlled = controlledProvider('DEFAULT_BRIDGE_BG_OK');
    try {
      const res = await dispatchAgent(
        { description: 'default wired bg', prompt: 'run background', subagent_type: 'worker-probe', run_in_background: true },
        { provider: controlled.provider, resolveAgentDef: () => TEST_DEF, parentTurnId: 'turn-def-1', parentSessionId: 'sess-def-1' },
      );
      await controlled.started;

      const verifyStore = new WorkerRegistryStore(join(isoRoot, 'nexus', 'worker-registry.sqlite'));
      openStores.push(verifyStore);
      const row = verifyStore.getWorker(res.taskId);
      expect(row).toBeDefined();
      expect(row!.kind).toBe('pane-agent');
      expect(row!.parent).toBe('turn-def-1');
      expect(row!.fanout).toBe('sess-def-1');
      expect(row!.actualState).toBe('working');

      // Background sub-agent immediately opened an els virtual child tab
      expect(openedTabs.length).toBe(1);
      expect(openedTabs[0]).toContain('default wired bg');
      expect(childTabs.tree('OP').some((r) => r.id === res.taskId && r.state === 'working')).toBe(true);

      controlled.release();
      const out = await dispatchAgentOutput({ taskId: res.taskId, block: true, timeoutMs: 5_000 }, { registry: globalAgentRegistry });
      expect(out.state).toBe('done');
      expect(out.text).toBe('DEFAULT_BRIDGE_BG_OK');
      expect(verifyStore.getWorker(res.taskId)!.actualState).toBe('done');
      expect(ensureDefaultAgentWorkerBridge()).not.toBeNull();
    } finally {
      controlled.release();
      elsProducer.dispose();
    }
  });

  // Live peer identity and process birth stamps are supported only on Darwin; other kernels fail closed.
  test.skipIf(process.platform !== 'darwin')('E2E live socket: background dispatchAgent registers worker-registry.sqlite row and opens els ls virtual child tab via agent-events', async () => {
    const isoRoot = mkdtempSync(join(tmpdir(), 'agent-as-worker-e2e-sock-'));
    tempDirs.push(isoRoot);
    setTestStateRoot(isoRoot);
    setActiveAgentWorkerBridge(null);

    const spawnedEnvs: Record<string, string>[] = [];
    const startStamp = processStartStamp(process.pid);
    expect(startStamp).toBeTruthy();
    const server = await startElsServer({
      stateRoot: isoRoot,
      spawn: (_cmd, _cwd, _title, env) => {
        spawnedEnvs.push({ ...env });
        return {
          id: 'pty_e2e_1',
          pid: process.pid,
          processBinding: { pid: process.pid, start: startStamp!, generation: 'e2e-sock-fixture' },
          isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {},
        };
      },
    });
    if ('exitCode' in server) throw new Error(server.message);

    let wire: { dispose(): void } = { dispose: () => {} };
    const controlled = controlledProvider('E2E_SOCK_OK');
    try {
      const created = server.core.newPane({ ws: 'OP', cwd: isoRoot, command: ['sh'], title: 'parent-tui' });
      expect(created.exitCode).toBe(0);
      const paneEnv = spawnedEnvs[0]!;
      expect(paneEnv.ELANOUS_ELS_WS).toBe('OP');
      expect(paneEnv.ELANOUS_ELS_PANE_TOKEN).toBeTruthy();

      const emitter = getAgentEventEmitter(paneEnv);
      expect(emitter).toBeDefined();
      wire = wireAgentChildEvents({ registry: globalAgentRegistry, emitter, cwd: isoRoot });

      const res = await dispatchAgent(
        { description: 'e2e socket bg', prompt: 'run e2e', subagent_type: 'worker-probe', run_in_background: true },
        { provider: controlled.provider, resolveAgentDef: () => TEST_DEF, parentTurnId: 'turn-e2e-1', parentSessionId: 'sess-e2e-1' },
      );
      await controlled.started;
      await emitter!.flush();
      await new Promise((r) => setTimeout(r, 30));

      const verifyStore = new WorkerRegistryStore(join(isoRoot, 'nexus', 'worker-registry.sqlite'));
      openStores.push(verifyStore);
      const row = verifyStore.getWorker(res.taskId);
      expect(row).toBeDefined();
      expect(row!.kind).toBe('pane-agent');
      expect(row!.actualState).toBe('working');

      const lsRes = server.core.list();
      expect(lsRes.exitCode, lsRes.message).toBe(0);
      const ls = JSON.parse(lsRes.message) as {
        panes: Array<{ title: string; kind?: string; wsName?: string; ws?: string }>;
      };
      expect(ls.panes.length).toBeGreaterThanOrEqual(2);
      expect(ls.panes.some((p) => p.kind === 'harness-child' && p.title.includes('e2e socket bg'))).toBe(true);

      controlled.release();
      const out = await dispatchAgentOutput({ taskId: res.taskId, block: true, timeoutMs: 5_000 }, { registry: globalAgentRegistry });
      await emitter!.flush();
      expect(out.state).toBe('done');
      expect(verifyStore.getWorker(res.taskId)!.actualState).toBe('done');
    } finally {
      controlled.release();
      wire.dispose();
      await server.close();
    }
  });

  test('broken default worker registry root aborts dispatchAgent before provider execution', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-as-worker-failclosed-'));
    tempDirs.push(dir);
    const blockingFile = join(dir, 'not-a-directory');
    writeFileSync(blockingFile, 'blocked');
    setTestStateRoot(blockingFile);
    setActiveAgentWorkerBridge(null);
    let calls = 0;
    const provider = immediateProvider('unexpected');
    provider.streamChat = async function* () { calls++; yield { type: 'text', delta: 'unexpected' }; };
    const before = globalAgentRegistry.list().length;
    for (let i = 0; i < 2; i++) {
      await expect(dispatchAgent(
        { description: 'blocked task', prompt: 'must not run', subagent_type: 'worker-probe' },
        { provider, resolveAgentDef: () => TEST_DEF, awaitResult: true },
      )).rejects.toThrow();
    }
    expect(calls).toBe(0);
    expect(globalAgentRegistry.list().length).toBe(before);
  });

  test('foreground dispatch forwards text despite a failing observer', async () => {
    const seen: string[] = [];
    const result = await dispatchAgent(
      { description: 'stream text', prompt: 'respond', subagent_type: 'worker-probe' },
      {
        provider: immediateProvider('streamed answer'), resolveAgentDef: () => TEST_DEF, awaitResult: true,
        onChildText: (delta) => { seen.push(delta); throw new Error('observer failed'); },
      },
    );
    expect(seen).toEqual(['streamed answer']);
    expect(result.output).toContain('streamed answer');
  });

  test('land repair proof runs the broken remote registry through both simulation engines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-remote-scene-'));
    tempDirs.push(dir);
    const result = await runSimWorlds({ stateRoot: dir, runId: 'land-repair-63588', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63588-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  }, 120_000);

  test('broken default worker registry also prevents heavy remote dispatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-remote-failclosed-'));
    tempDirs.push(dir);
    const blockingFile = join(dir, 'not-a-directory');
    writeFileSync(blockingFile, 'blocked');
    setTestStateRoot(blockingFile);
    setActiveAgentWorkerBridge(null);
    let remoteCalls = 0;
    bindSubagentOverflow({
      async hosts() { return [{ name: 'remote', target: 'child-harness', online: true, freeSlots: 1 }]; },
      async runRemote() { remoteCalls++; return { ok: true, output: 'unexpected' }; },
    });
    const before = globalAgentRegistry.list().length;
    try {
      for (let i = 0; i < 2; i++) {
        await expect(dispatchAgent(
          { description: 'remote blocked', prompt: 'must not run', budget_minutes: 30 },
          { provider: immediateProvider('unexpected'), resolveAgentDef: () => TEST_DEF },
        )).rejects.toThrow();
      }
      expect(remoteCalls).toBe(0);
      expect(globalAgentRegistry.list().length).toBe(before);
    } finally {
      bindSubagentOverflow(null);
    }
  });
});
