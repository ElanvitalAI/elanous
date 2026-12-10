import { expect, test } from 'bun:test';
import { continueChildHarness } from '../worker/child-harness-continue.js';

const policy = { continueCap: 0, argv: ['agent', '{goal}'] };

test('main control: a completed turn without a live child returns done', async () => {
  const result = await continueChildHarness({
    goal: 'work', policy,
    run: async () => ({ out: JSON.stringify({ reply: 'Completed.', sessionId: 'control' }), exitCode: 0 }),
  });
  expect(result).toEqual({ state: 'done', turns: 1, sessionId: 'control', reply: 'Completed.', reason: 'reply is not interim' });
  console.log(`CONTROL completed=${result.state}`);
});

test('main control: an explicitly interim turn without a live child returns budget when continuation is disabled', async () => {
  const result = await continueChildHarness({
    goal: 'work', policy,
    run: async () => ({ out: JSON.stringify({ reply: 'still working', sessionId: 'control' }), exitCode: 0 }),
  });
  expect(result).toEqual({ state: 'budget', turns: 1, sessionId: 'control', reply: 'still working', reason: 'continue cap 0 spent · last exit 0 · still interim' });
  console.log(`CONTROL interim=${result.state}`);
});

// Baseline report: origin/main 71b9809476cee9d5fef89a4721c4742ca746abe1; head 9ee843f23628c82b63e967ff800613f4b97bee8d.
// Reproduce from repo root (the copied test is not present on main):
// mkdir -p .elanous-test/main-baseline; git archive 71b9809476cee9d5fef89a4721c4742ca746abe1 | tar -x -C .elanous-test/main-baseline
// ln -s "$(pwd)/node_modules" .elanous-test/main-baseline/node_modules; cp src/core-turn/child-harness-bg-subagent-wait.test.ts .elanous-test/main-baseline/src/core-turn/
// (cd .elanous-test/main-baseline && bun test src/core-turn/child-harness-bg-subagent-wait.test.ts)
// CONTROL completed=done
// CONTROL interim=budget
// RED before=done child=running receipt=child-result-123 automatic-follow-up=none manual-follow-up=end_turn
// 3 pass; 0 fail. The child is simulated; the exported turn and harness functions are real.
// Scene: bun bin/elanous.mjs --test sim run supervisors/CHILD-HARNESS-BG-SUBAGENT-WAIT --seeds 1..3
// GREEN supervisors:supervisors/CHILD-HARNESS-BG-SUBAGENT-WAIT · 1 scene × 3 seed (both) · pass 3/3 · 5201ms · digest 843eb86a4f79
// Mutation: replace the scene literal 'RED before=done' with 'RED before=waiting', then run the scene with --seeds 1 --engine legacy.
// FAIL CHILD-HARNESS-BG-SUBAGENT-WAIT seed 1 legacy=regression 881ms · missing literal: RED before=waiting child=running receipt=child-result-123 automatic-follow-up=none manual-follow-up=end_turn
// After restoring: GREEN supervisors:supervisors/CHILD-HARNESS-BG-SUBAGENT-WAIT · 1 scene × 1 seed (legacy) · pass 1/1 · 964ms · digest e2e097564c32
import { runCoreTurn } from './run-core-turn.js';
import type { LLMProvider } from '../llm.js';
import { AgentRegistry } from '../agent/registry.js';
import { TaskNotificationQueue, wireTaskNotifications, renderTaskNotificationsXml } from '../agent/task-notification.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';

test('RED baseline: harness finishes before child result; a separately driven follow-up can receive it', async () => {
  let release!: (value: string) => void;
  const child = new Promise<string>(resolve => { release = resolve; });
  const registry = new AgentRegistry();
  const queue = new TaskNotificationQueue();
  const dispose = wireTaskNotifications(queue, registry);
  const task = registry.register({ name: 'probe', systemPrompt: '' }, 'perform work', { id: 'child-1' });
  task.background = true;
  task.parentSessionId = 'child-wait-probe';
  let running!: Promise<string>;
  let calls = 0;
  const observed: string[] = [];
  const provider: LLMProvider = {
    name: 'child-wait-probe', defaultModel: 'probe', available: () => true,
    async *chat() {},
    async *streamChat(messages) {
      observed.push(JSON.stringify(messages));
      if (calls++ === 0) yield { type: 'tool_call', id: 'spawn', name: 'Agent', args: { run_in_background: true, prompt: 'perform work' } };
      else yield { type: 'text', delta: '병렬로 진행 중입니다' };
    },
  };
  const dir = mkdtempSync(join(tmpdir(), 'child-wait-probe-'));
  const previous = getElanousConfigDirOverride();
  setElanousConfigDir(dir);
  try {
    let spawnCount = 0;
    let coreStop = '';
    const result = await continueChildHarness({
      goal: 'perform work', policy,
      run: async () => {
        const turn = await runCoreTurn({
          sessionId: 'child-wait-probe',
          messages: [{ role: 'user', content: 'perform work' }],
          userText: 'perform work',
          tools: [{ name: 'Agent', description: 'spawn agent', parameters: { type: 'object', properties: {} } }],
          initialProvider: provider,
          signal: new AbortController().signal,
          dispatchTool: async (name, args) => {
            expect(name).toBe('Agent');
            expect(args.run_in_background).toBe(true);
            spawnCount++;
            running = registry.runManaged(task.id, async () => child);
            return { status: 'running', taskId: 'child-1' };
          },
        });
        coreStop = turn.stopReason;
        return { out: JSON.stringify({ reply: turn.finalText, sessionId: 'child-wait-probe' }), exitCode: 0 };
      },
    });
    expect(spawnCount).toBe(1);
    expect(task.state).toBe('running');
    expect(queue.size).toBe(0);
    expect(coreStop).toBe('end_turn');
    expect(result).toEqual({ state: 'done', turns: 1, sessionId: 'child-wait-probe', reply: '병렬로 진행 중입니다', reason: 'reply is not interim' });
    expect(observed.join('\n')).not.toContain('child-result-123');
    release('child-result-123');
    await running;
    expect(task.state).toBe('done');
    expect(queue.size).toBe(1);
    expect(observed.join('\n')).not.toContain('child-result-123');
    const notification = renderTaskNotificationsXml(queue.drainForParentSessionOrUnscoped('child-wait-probe'));
    expect(notification).toContain('<output>child-result-123</output>');
    const followUp = await runCoreTurn({
      sessionId: 'child-wait-probe', messages: [{ role: 'user', content: notification }],
      userText: 'process completed child', tools: [], initialProvider: provider,
      signal: new AbortController().signal, dispatchTool: async () => null,
    });
    expect(observed.at(-1)).toContain('child-result-123');
    expect(followUp.stopReason).toBe('end_turn');
    console.log(`RED before=done child=running receipt=child-result-123 automatic-follow-up=none manual-follow-up=${followUp.stopReason}`);
  } finally {
    dispose();
    release('cleanup');
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous);
    rmSync(dir, { recursive: true, force: true });
  }
});
