import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchAgent } from '../src/skills/tools/agent.js';
import { globalAgentRegistry } from '../src/agent/registry.js';
import type { AgentDefinition } from '../src/agent/types.js';
import type { LLMProvider } from '../src/llm.js';
import { debug } from '../src/debug/log.js';
import { __resetSessionWorkingDir, getSessionCwd, setSessionCwd } from '../src/session/working-dir.js';
import { enterWorktreeRuntime } from '../src/tool-runtime/git-worktree-runtimes.js';

let worktreeRun: (req: { name: string }) => Promise<{ path: string; branch: string }>;
let restoreWorktreeRunSpy = () => {};

const definition: AgentDefinition = {
  name: 'worker',
  systemPrompt: 'work',
};

function provider(): LLMProvider {
  return {
    name: 'fake',
    defaultModel: 'fake',
    available: () => true,
    async *streamChat() {
      yield { type: 'text', delta: 'completed' };
    },
    async *chat() {
      yield 'completed';
    },
  };
}

function args(isolation?: 'worktree' | 'cwd') {
  return {
    description: 'isolated worker',
    prompt: 'complete the task',
    subagent_type: 'worker',
    ...(isolation ? { isolation } : {}),
  };
}

function opts() {
  return {
    provider: provider(),
    resolveAgentDef: (name: string) => name === 'worker' ? definition : undefined,
  };
}

const savedProviderEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const key of ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM']) {
    savedProviderEnv[key] = process.env[key];
  }
  process.env.ELANOUS_LLM_MODE = 'real';
  delete process.env.ELANOUS_TEST_FAKE_LLM;
  const worktreeRunSpy = spyOn(enterWorktreeRuntime, 'run').mockImplementation(req => (
    worktreeRun({ name: String(req.name ?? '') }) as ReturnType<typeof enterWorktreeRuntime.run>
  ));
  restoreWorktreeRunSpy = () => worktreeRunSpy.mockRestore();
  globalAgentRegistry.clear();
  debug.enable();
  debug.clear();
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedProviderEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  restoreWorktreeRunSpy();
  globalAgentRegistry.clear();
  __resetSessionWorkingDir();
  debug.disable();
});

describe('dispatchAgent worktree isolation', () => {
  test('inherits the session cwd without reporting isolation', async () => {
    const sessionCwd = mkdtempSync(join(tmpdir(), 'agent-inherited-cwd-'));
    setSessionCwd(sessionCwd, 'tool');
    const spawnEvents: string[] = [];
    const unregister = debug.registerSink({ name: 'test-spawn', emit: rec => {
      if (rec.category === 'agent.spawn') spawnEvents.push(rec.event);
    } });

    try {
      // #38772: blocking, so this run does not finish in the background into the next test's debug tail.
      const result = await dispatchAgent({ ...args(), run_in_background: false }, opts());
      const task = globalAgentRegistry.get(result.taskId);

      expect(result.cwd).toBe(sessionCwd);
      expect(result.isolation).toBeUndefined();
      expect(task?.cwd).toBe(sessionCwd);
      expect(spawnEvents).toContain('inherited-cwd');
    } finally {
      unregister();
      rmSync(sessionCwd, { recursive: true, force: true });
    }
  });

  test('falls back to the non-git session cwd and reports cwd isolation', async () => {
    const nonGitCwd = mkdtempSync(join(tmpdir(), 'agent-non-git-'));
    setSessionCwd(nonGitCwd, 'tool');
    const spawnEvents: string[] = [];
    const unregister = debug.registerSink({ name: 'test-spawn', emit: rec => {
      if (rec.category === 'agent.spawn') spawnEvents.push(rec.event);
    } });
    worktreeRun = async () => {
      throw new Error(`EnterWorktree: session cwd ${nonGitCwd} is not inside a git repo`);
    };

    try {
      // #38772: the default is background; the completed output needs the blocking call.
      const result = await dispatchAgent({ ...args('worktree'), run_in_background: false }, opts());
      const task = globalAgentRegistry.get(result.taskId);

      expect(result.output).toBe('completed');
      expect(result.cwd).toBe(nonGitCwd);
      expect(result.isolation).toBe('cwd');
      expect(task?.cwd).toBe(nonGitCwd);
      expect(spawnEvents).toContain('worktree-fallback-cwd');
    } finally {
      unregister();
      rmSync(nonGitCwd, { recursive: true, force: true });
    }
  });

  test('preserves worktree cwd and reports worktree isolation when creation succeeds', async () => {
    const worktreeCwd = '/tmp/agent-created-worktree';
    worktreeRun = async (req) => {
      expect(req.name).toMatch(/^worker-[a-f0-9]{8}$/);
      return { path: worktreeCwd, branch: `agent/${req.name}` };
    };

    const result = await dispatchAgent(args('worktree'), opts());
    const task = globalAgentRegistry.get(result.taskId);

    expect(result.cwd).toBe(worktreeCwd);
    expect(result.isolation).toBe('worktree');
    expect(task?.cwd).toBe(worktreeCwd);
    expect(debug.tail(20).join('\n')).toContain('[agent.spawn] worktree');
  });

  test('preserves explicit cwd isolation without entering a worktree', async () => {
    const sessionCwd = mkdtempSync(join(tmpdir(), 'agent-cwd-'));
    setSessionCwd(sessionCwd, 'tool');
    let enteredWorktree = false;
    worktreeRun = async () => {
      enteredWorktree = true;
      return { path: '/tmp/unexpected-worktree', branch: 'unexpected' };
    };

    try {
      const result = await dispatchAgent(args('cwd'), opts());
      const task = globalAgentRegistry.get(result.taskId);

      expect(enteredWorktree).toBe(false);
      expect(result.cwd).toBe(sessionCwd);
      expect(result.isolation).toBe('cwd');
      expect(task?.cwd).toBe(sessionCwd);
    } finally {
      rmSync(sessionCwd, { recursive: true, force: true });
    }
  });

  test('propagates worktree failures other than a non-git session cwd', async () => {
    worktreeRun = async () => {
      throw new Error('EnterWorktree: branch already exists');
    };

    await expect(dispatchAgent(args('worktree'), opts())).rejects.toThrow('EnterWorktree: branch already exists');
  });

  test('restores the parent session cwd when worktree entry fails after moving it', async () => {
    const parentCwd = mkdtempSync(join(tmpdir(), 'agent-parent-cwd-fail-'));
    const strayWorktree = mkdtempSync(join(tmpdir(), 'agent-wt-stray-'));
    setSessionCwd(parentCwd, 'tool');
    worktreeRun = async () => {
      setSessionCwd(strayWorktree, 'tool');
      throw new Error('EnterWorktree: branch already exists');
    };

    try {
      await expect(dispatchAgent(args('worktree'), opts())).rejects.toThrow('EnterWorktree: branch already exists');
      expect(getSessionCwd()).toBe(parentCwd);
    } finally {
      rmSync(parentCwd, { recursive: true, force: true });
      rmSync(strayWorktree, { recursive: true, force: true });
    }
  });

  test('spawning a worktree-isolated agent leaves the parent session cwd unchanged', async () => {
    const parentCwd = mkdtempSync(join(tmpdir(), 'agent-parent-cwd-'));
    const firstWorktree = mkdtempSync(join(tmpdir(), 'agent-wt-a-'));
    const secondWorktree = mkdtempSync(join(tmpdir(), 'agent-wt-b-'));
    setSessionCwd(parentCwd, 'tool');
    let spawnCount = 0;
    worktreeRun = async (req) => {
      spawnCount += 1;
      const path = spawnCount === 1 ? firstWorktree : secondWorktree;
      // Mirror enterWorktreeRuntime: it mutates the parent session cwd.
      setSessionCwd(path, 'tool');
      return { path, branch: `agent/${req.name}` };
    };

    try {
      const first = await dispatchAgent(args('worktree'), opts());
      expect(getSessionCwd()).toBe(parentCwd);
      expect(first.cwd).toBe(firstWorktree);
      expect(first.isolation).toBe('worktree');

      const second = await dispatchAgent(args('worktree'), opts());
      expect(getSessionCwd()).toBe(parentCwd);
      expect(second.cwd).toBe(secondWorktree);
      expect(second.isolation).toBe('worktree');
      expect(first.cwd).not.toBe(second.cwd);
      expect(debug.tail(40).join('\n')).toContain('[agent.spawn] worktree-parent-cwd-restored');
    } finally {
      rmSync(parentCwd, { recursive: true, force: true });
      rmSync(firstWorktree, { recursive: true, force: true });
      rmSync(secondWorktree, { recursive: true, force: true });
    }
  });
});
