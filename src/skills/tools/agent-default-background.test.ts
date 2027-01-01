import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import type { LLMProvider } from '../../llm.js';
import { globalTaskNotificationQueue } from '../../agent/task-notification.js';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, dispatchAgent } from './agent.js';

test('an Agent without an explicit mode waits for its child', async () => {
  let release!: () => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const provider: LLMProvider = {
    name: 'gated', defaultModel: 'gated', available: () => true,
    async *streamChat() { started(); await hold; yield { type: 'text', delta: 'child complete' }; },
    async *chat() {},
  };
  const result = dispatchAgent({ description: 'long child', prompt: 'independent long child' }, {
    provider, resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
  });
  try {
    await running;
    // source: graphs/policies/background-budget.yaml — observe well before the detach cap.
    // Wait briefly to verify the held child has not returned a ticket.
    const first = await Promise.race([result, new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 100))]);
    expect(first).toBe('blocked');
    release();
    const completed = await result;
    expect(completed.background).toBeUndefined();
    expect(completed.output).toBe('child complete');
    expect(completed.output).toContain('child complete');
  } finally {
    release();
    await result;
  }
});

test('an explicitly synchronous Agent completes before the detach cap', async () => {
  let release!: () => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const provider: LLMProvider = {
    name: 'gated', defaultModel: 'gated', available: () => true,
    async *streamChat() { started(); await hold; yield { type: 'text', delta: 'child complete' }; },
    async *chat() {},
  };
  const result = dispatchAgent({ description: 'short synchronous child', prompt: 'independent child', run_in_background: false }, {
    provider, parentSessionId: 'sync-cap-test', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
  });
  try {
    await running;
    // source: graphs/policies/background-budget.yaml — observe before the detach cap.
    // Allow a short observation window while the child remains held.
    const first = await Promise.race([result, new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 100))]);
    expect(first).toBe('blocked');
    release();
    const completed = await result;
    expect(completed.background).toBeUndefined();
    expect(completed.output).toContain('child complete');
    expect(globalTaskNotificationQueue.drainForParentSession('sync-cap-test')).toEqual([]);
  } finally {
    release();
    await result;
  }
});

test('an explicitly synchronous Agent detaches after ten seconds', async () => {
  let release!: () => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const provider: LLMProvider = {
    name: 'gated', defaultModel: 'gated', available: () => true,
    async *streamChat() { started(); await hold; yield { type: 'text', delta: 'child complete' }; },
    async *chat() {},
  };
  const result = dispatchAgent({ description: 'long synchronous child', prompt: 'independent child', run_in_background: false }, {
    provider, parentSessionId: 'sync-cap-test', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
  });
  try {
    await running;
    const first = await Promise.race([result, new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 11000))]);
    expect(first).not.toBe('blocked');
    if (first !== 'blocked') {
      expect(first.background).toBe(true);
      release();
      const deadline = Date.now() + 1000;
      while (!globalTaskNotificationQueue.has(first.taskId) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      const notification = globalTaskNotificationQueue.drainForParentSession('sync-cap-test');
      expect(notification.map(item => [item.taskId, item.output])).toContainEqual([first.taskId, 'child complete']);
    }
  } finally {
    release();
    await result;
  }
}, 15000);

test('queued work delivers completion under its original ticket', async () => {
  const releases: Array<() => void> = [];
  let calls = 0;
  const provider: LLMProvider = {
    name: 'gated', defaultModel: 'gated', available: () => true,
    async *streamChat() { calls++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'queued result' }; },
    async *chat() {},
  };
  const opts = { provider, parentSessionId: 'queue-ticket-test', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) };
  const waitFor = async (predicate: () => boolean) => {
    const deadline = Date.now() + 2000;
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(predicate()).toBe(true);
  };
  try {
    for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) await dispatchAgent({ description: `queue ${i}`, prompt: `queue ${i}`, run_in_background: true }, opts);
    await waitFor(() => calls === AGENT_TOOL_BACKGROUND_FANOUT_CEILING);
    const ticket = await dispatchAgent({ description: 'queue ninth', prompt: 'queue ninth', run_in_background: true }, opts);
    expect(ticket.background).toBe(true);
    releases[0]!();
    await waitFor(() => calls === AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1);
    releases[AGENT_TOOL_BACKGROUND_FANOUT_CEILING]!();
    await waitFor(() => globalTaskNotificationQueue.has(ticket.taskId));
    const notices = globalTaskNotificationQueue.drainForParentSession('queue-ticket-test');
    expect(notices.map(notice => [notice.taskId, notice.output])).toContainEqual([ticket.taskId, 'queued result']);
  } finally {
    for (const release of releases) release();
  }
}, 5000);

test('explicit queue waiting detaches within ten seconds', async () => {
  const releases: Array<() => void> = [];
  let calls = 0;
  const provider: LLMProvider = {
    name: 'gated', defaultModel: 'gated', available: () => true,
    async *streamChat() { calls++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'done' }; },
    async *chat() {},
  };
  const opts = { provider, parentSessionId: 'queue-cap-test', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) };
  try {
    for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) await dispatchAgent({ description: `cap ${i}`, prompt: `cap ${i}`, run_in_background: true }, opts);
    while (calls < AGENT_TOOL_BACKGROUND_FANOUT_CEILING) await new Promise(resolve => setTimeout(resolve, 5));
    const pending = dispatchAgent({ description: 'cap ninth', prompt: 'cap ninth', run_in_background: true, wait_for_slot: true }, opts);
    const first = await Promise.race([pending, new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 11000))]);
    expect(first).not.toBe('blocked');
    if (first !== 'blocked') {
      expect(first.background).toBe(true);
      releases[0]!();
      const deadline = Date.now() + 1000;
      while (calls < AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      expect(calls).toBe(AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1);
      // source: #66914 — retain main's nine-call check when its eight-slot limit applies.
      if (AGENT_TOOL_BACKGROUND_FANOUT_CEILING === 8) {
      expect(calls).toBe(9);
      }
    }
  } finally {
    for (const release of releases) release();
  }
}, 15000);

test('foreground queue waiting detaches and retains its completion ticket', async () => {
  const releases: Array<() => void> = [];
  let calls = 0;
  const provider: LLMProvider = {
    name: 'gated', defaultModel: 'gated', available: () => true,
    async *streamChat() { calls++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'queued foreground answer' }; },
    async *chat() {},
  };
  const opts = { provider, parentSessionId: 'foreground-queue-cap-test', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) };
  try {
    for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
      await dispatchAgent({ description: `occupied ${i}`, prompt: `occupied ${i}`, run_in_background: true }, opts);
    }
    // source: graphs/policies/background-budget.yaml — bound admission observation.
    const deadline = Date.now() + 2000;
    // Wait for all local slots to become occupied before testing queue admission.
    while (calls < AGENT_TOOL_BACKGROUND_FANOUT_CEILING && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(calls).toBe(AGENT_TOOL_BACKGROUND_FANOUT_CEILING);
    const pending = dispatchAgent({ description: 'queued foreground', prompt: 'queued foreground', wait_for_slot: true }, opts);
    // source: src/turn-capsule/contract.ts — allow slightly beyond the synchronous cap.
    // Bound the wait to detect a missing detach.
    const first = await Promise.race([pending, new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 11000))]);
    expect(first).not.toBe('blocked');
    if (first !== 'blocked') {
      expect(first.background).toBe(true);
      releases[0]!();
      // source: graphs/policies/background-budget.yaml — bound queue completion observation.
      const completionDeadline = Date.now() + 2000;
      // Wait for the queued child to start after a local slot is released.
      while (calls < AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1 && Date.now() < completionDeadline) await new Promise(resolve => setTimeout(resolve, 5));
      expect(calls).toBe(AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1);
      releases[AGENT_TOOL_BACKGROUND_FANOUT_CEILING]!();
      // Wait for the completion notification bearing the original admission ticket.
      while (!globalTaskNotificationQueue.has(first.taskId) && Date.now() < completionDeadline) await new Promise(resolve => setTimeout(resolve, 5));
      const notices = globalTaskNotificationQueue.drainForParentSession('foreground-queue-cap-test');
      expect(notices.map(notice => [notice.taskId, notice.output])).toContainEqual([first.taskId, 'queued foreground answer']);
    }
  } finally {
    for (const release of releases) release();
  }
}, 15000);

test('an internal awaitResult Agent is not detached by the ten-second sync cap and returns the real answer', async () => {
  const provider: LLMProvider = {
    name: 'slow', defaultModel: 'slow', available: () => true,
    async *streamChat() { await new Promise(resolve => setTimeout(resolve, 10500)); yield { type: 'text', delta: 'awaited answer' }; },
    async *chat() {},
  };
  const result = await dispatchAgent({ description: 'awaited child', prompt: 'awaited internal child' }, {
    provider, awaitResult: true, parentSessionId: 'await-result-test',
    resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
  });
  expect(result.background).toBeUndefined();
  expect(result.output).toContain('awaited answer');
  expect(globalTaskNotificationQueue.drainForParentSession('await-result-test')).toEqual([]);
}, 20000);

test('an Agent without an explicit mode waits for its child and returns its answer', async () => {
  const provider: LLMProvider = {
    name: 'answer', defaultModel: 'answer', available: () => true,
    async *streamChat() { yield { type: 'text', delta: 'child complete' }; },
    async *chat() {},
  };
  const completed = await dispatchAgent({ description: 'child', prompt: 'answer' }, {
    provider, resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
  });
  expect(completed.background).toBeUndefined();
  expect(completed.output).toContain('child complete');
});

test('nine sequential foreground requests each reach the child', async () => {
  let calls = 0;
  const provider: LLMProvider = {
    name: 'counted', defaultModel: 'counted', available: () => true,
    async *streamChat() { calls++; yield { type: 'text', delta: 'done' }; },
    async *chat() {},
  };
  // source: #66914 — preserve the earlier nine-request admission check.
  for (let i = 0; i < 9; i++) {
    await dispatchAgent({ description: `sequential ${i}`, prompt: 'respond' }, {
      provider, resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
    });
  }
  expect(calls).toBe(9);
});

const root = resolve(import.meta.dir, '../../ux-sim/worlds');

test('repair proof exercises Agent mode and overflow in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-66914-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-66914-PROOF',
      seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/goal-land-repair-66914-proof.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('Agent foreground default and explicit background survive both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-65414-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-65414-PROOF',
      seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/goal-land-repair-65414-proof.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
