// ELN-CAPSULE-COMPLETION-SCOPED — a seat's capsule completions belong to the session that started them, and a
// supplement completion still reaches an idle seat as a visible notice (never a turn).
// Expectations are literals (rule 11): session ids, labels and the notice text are written out, not rebuilt from
// product helpers.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRegistry, globalAgentRegistry } from '../agent/registry.js';
import { globalTaskNotificationQueue, TaskNotificationQueue, wireTaskNotifications } from '../agent/task-notification.js';
import type { AgentTask } from '../agent/types.js';
import { dispatchSelfImplementManaged, ManagedTaskAdmissionStore } from '../boot/daemon-tools/self-implement.js';
import type { LLMProvider } from '../llm.js';
import { enqueueShellCompletionNotice } from '../skills/tools/shell.js';
import { drainNextTuiNotifications } from '../turn-capsule/session-drain.js';
import { CAPSULE_FRAME_PREFIX, parseCapsuleFrame } from '../turn-capsule/capsule-frame.js';
import { wireCapsuleDoneKnock } from '../tui/capsule-done-knock.js';
import { createChildNoticeProducers } from '../tui/core/notice-producers.js';
import { createNextTuiQueue } from '../tui/core/queue.js';
import type { CapsuleEvent } from '../turn-capsule/contract.js';
import { buildReplTools, watchCapsuleDone } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const freshQueue = (): TaskNotificationQueue => {
  const dir = mkdtempSync(join(tmpdir(), 'capsule-scoped-'));
  dirs.push(dir);
  return new TaskNotificationQueue(join(dir, 'results'));
};

describe('① completions are scoped to the starting session', () => {
  test('two sessions with concurrent RunShell bg completions each drain only their own', () => {
    const queue = freshQueue();
    enqueueShellCompletionNotice({ handle: { id: 'h-a' } as never, ok: true, exitCode: 0, durationMs: 5,
      label: 'job of A', parentSessionId: 'sess-A' }, queue);
    enqueueShellCompletionNotice({ handle: { id: 'h-b' } as never, ok: true, exitCode: 0, durationMs: 7,
      label: 'job of B', parentSessionId: 'sess-B' }, queue);
    const a = drainNextTuiNotifications(queue, 'sess-A');
    const b = drainNextTuiNotifications(queue, 'sess-B');
    expect(a.map((n) => [n.parentSessionId, n.label])).toEqual([['sess-A', 'job of A']]);
    expect(b.map((n) => [n.parentSessionId, n.label])).toEqual([['sess-B', 'job of B']]);
  });

  test('two sessions with concurrent background Agent completions each drain only their own', () => {
    const registry = new AgentRegistry();
    const queue = freshQueue();
    // Production registry → queue wiring (the same one the global pair uses at module load).
    const stop = wireTaskNotifications(queue, registry);
    const spawn = (sessionId: string, label: string): AgentTask => registry.spawn({
      definition: { name: 'general', description: 'd', systemPrompt: 'p' }, prompt: 'go', background: true,
      parentSessionId: sessionId, label,
    } as never).task;
    const a = spawn('sess-A', 'agent of A');
    const b = spawn('sess-B', 'agent of B');
    for (const task of [b, a]) { task.state = 'done'; registry.notifyTaskDone(task); }
    stop();
    expect(drainNextTuiNotifications(queue, 'sess-A').map((n) => n.label)).toEqual(['agent of A']);
    expect(drainNextTuiNotifications(queue, 'sess-B').map((n) => n.label)).toEqual(['agent of B']);
  });

  test('the Next REPL hands its session id to the Agent spawn (was undefined → any session drained it)', async () => {
    const seen: Array<string | undefined> = [];
    const spy = spyOn(globalAgentRegistry, 'spawn').mockImplementation(((opts: { parentSessionId?: string }) => {
      seen.push(opts.parentSessionId);
      throw new Error('stop-at-spawn');
    }) as never);
    try {
      for (const sessionId of ['sess-A', 'sess-B']) {
        const tools = buildReplTools({ nextTui: true, sessionId });
        await tools.dispatch('Agent', { description: 'scoped probe', prompt: 'noop', reason: 'fixture', run_in_background: true }).catch(() => undefined);
      }
    } finally {
      spy.mockRestore();
    }
    expect(seen).toEqual(['sess-A', 'sess-B']);
  }, 15_000);
});

describe('② a supplement completion is visible to an idle seat', () => {
  test('supplement Agent done → one capsule-done frame → one queued notice, no turn opened', () => {
    const registry = new AgentRegistry();
    const listeners: Array<(event: CapsuleEvent) => void> = [];
    const watch = watchCapsuleDone('sess-idle', registry, new Set(), (line) => {
      const event = parseCapsuleFrame(line.slice(CAPSULE_FRAME_PREFIX.length).trimEnd(), 'sess-idle');
      if (event) for (const listener of listeners) listener(event);
    });
    // Production TUI side: the Next TUI queue and its notice producers, as entry.ts wires them.
    const tuiQueue = createNextTuiQueue({ log: () => undefined, turnLifeLog: () => undefined });
    const childNotices = createChildNoticeProducers(tuiQueue);
    let knocks = 0;
    const stop = wireCapsuleDoneKnock({
      sessionId: 'sess-idle',
      subscribe: (_sessionId, listener) => { listeners.push(listener); return () => undefined; },
      enqueue: (event) => childNotices.capsuleDone(event, event.endedAt),
      knock: () => { knocks++; },
      busy: () => false,
    });
    const task = registry.spawn({ definition: { name: 'general', description: 'd', systemPrompt: 'p' }, prompt: 'go',
      background: true, parentSessionId: 'sess-idle', completionDelivery: 'supplement', label: 'side check' } as never).task;
    task.state = 'done';
    task.startedAt = 10_000;
    task.finishedAt = 14_000;
    registry.notifyTaskDone(task);
    stop();
    watch.dispose();
    expect(tuiQueue.pendingTexts.length).toBe(1);
    expect(tuiQueue.pendingTexts[0]).toBe(`캡슐 완료: agent side check · ok · 4s — ok · capsule:${task.id}`);
    expect(tuiQueue.pendingTexts[0]).toStartWith('캡슐 완료: agent side check · ok · 4s — ok');
    expect(knocks).toBe(0);
  });
});

describe('ELN-CAPSULE-SCOPED-E2E-TEST (#39796 Terra FU): fake LLM E2E, shared file merge, and SelfImplement success notice', () => {
  test('fake LLM executes real buildReplTools background Agents for two sessions and each drains only its own completion', async () => {
    const sessA = `sess-e2e-A-${Date.now()}`;
    const sessB = `sess-e2e-B-${Date.now()}`;
    const provider: LLMProvider = {
      name: 'fake-scoped-llm',
      defaultModel: 'fake-scoped-llm',
      available: () => true,
      async *streamChat(messages) {
        const prompt = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        yield { type: 'text', delta: prompt.includes('TOKEN_A') ? 'fake-llm-result-A' : 'fake-llm-result-B' };
      },
      async *chat() {},
    };
    const doneSessions = new Set<string>();
    let resolveBoth!: () => void;
    const bothDone = new Promise<void>((resolve) => { resolveBoth = resolve; });
    const sub = globalAgentRegistry.onTaskDone((task) => {
      if (task.parentSessionId === sessA || task.parentSessionId === sessB) {
        doneSessions.add(task.parentSessionId);
        if (doneSessions.has(sessA) && doneSessions.has(sessB)) resolveBoth();
      }
    });
    const realSpawn = globalAgentRegistry.spawn.bind(globalAgentRegistry);
    const spawnSpy = spyOn(globalAgentRegistry, 'spawn').mockImplementation((opts) => realSpawn({ ...opts, provider }));
    try {
      const toolsA = buildReplTools({ nextTui: true, sessionId: sessA });
      const toolsB = buildReplTools({ nextTui: true, sessionId: sessB });
      await toolsA.dispatch('Agent', {
        description: 'agent of A', prompt: 'echo TOKEN_A', reason: 'scoped e2e A',
        subagent_type: 'general-purpose', run_in_background: true, isolation: 'cwd',
      });
      await toolsB.dispatch('Agent', {
        description: 'agent of B', prompt: 'echo TOKEN_B', reason: 'scoped e2e B',
        subagent_type: 'general-purpose', run_in_background: true, isolation: 'cwd',
      });
      await bothDone;
      const drainedA = drainNextTuiNotifications(globalTaskNotificationQueue, sessA).filter((n) => n.parentSessionId === sessA || n.parentSessionId === sessB);
      const drainedB = drainNextTuiNotifications(globalTaskNotificationQueue, sessB).filter((n) => n.parentSessionId === sessA || n.parentSessionId === sessB);
      expect(drainedA.map((n) => [n.parentSessionId, n.output])).toEqual([[sessA, 'fake-llm-result-A']]);
      expect(drainedB.map((n) => [n.parentSessionId, n.output])).toEqual([[sessB, 'fake-llm-result-B']]);
    } finally {
      spawnSpy.mockRestore();
      sub.dispose();
    }
  }, 15_000); // 출처: #39796 fake-LLM real buildReplTools E2E bound

  test('FU④: managed SelfImplement success enqueues a session-scoped done notification without leaking to sibling sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capsule-self-impl-'));
    dirs.push(dir);
    const registry = new AgentRegistry();
    const sharedPath = join(dir, 'agent-task-notifications.json');
    const queue = new TaskNotificationQueue(join(dir, 'results'), 10_000, sharedPath); // 출처: #39796 isolated queue cap
    const admissionStore = new ManagedTaskAdmissionStore(join(dir, 'admissions'));
    let markRunnerDone!: () => void;
    const runnerDone = new Promise<void>((resolve) => { markRunnerDone = resolve; });
    const receipt = await dispatchSelfImplementManaged(
      { feature: 'scoped success notification' },
      { cwd: dir, signal: new AbortController().signal, sessionId: 'sess-si-A' },
      async (opts) => {
        markRunnerDone();
        return { runId: opts.runId!, ok: true, stage: 'pr-opened', node: 'open-pr', outcome: 'completed' };
      },
      undefined, undefined, undefined, admissionStore,
      { registry, taskNotifications: queue },
    );
    if (!('taskId' in receipt)) throw new Error('expected launched SelfImplement receipt');
    await runnerDone;
    for (let i = 0; i < 40 && !queue.has(receipt.taskId); i++) { // 출처: #39796 microtask settle loop bound
      await new Promise((resolve) => setTimeout(resolve, 10)); // 출처: #39796 short poll interval
    }
    expect(drainNextTuiNotifications(queue, 'sess-si-B')).toEqual([]);
    const drainedA = drainNextTuiNotifications(queue, 'sess-si-A');
    expect(drainedA).toHaveLength(1);
    expect(drainedA[0]).toMatchObject({
      taskId: receipt.taskId,
      parentSessionId: 'sess-si-A',
      agentName: 'self-implement',
      state: 'done',
    });
    expect(drainedA[0]?.output).toContain('pr-opened');
  });
});
