import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AgentDefinition } from '../../../agent/types.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import {
  AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
  countLiveBackgroundFanout,
  dispatchAgent,
} from '../../../skills/tools/agent.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const stubDef: AgentDefinition = {
  name: 'slot-leak-worker',
  systemPrompt: 'You are a synthetic worker for slot leak verification.',
};

function hangingProvider(releases: Array<() => void>): LLMProvider {
  return {
    name: 'hanging-fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *streamChat(_messages, opts) {
      await new Promise<void>((resolve) => {
        if (opts?.signal?.aborted) {
          resolve();
          return;
        }
        const onAbort = () => resolve();
        opts?.signal?.addEventListener('abort', onAbort, { once: true });
        releases.push(() => {
          opts?.signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
      yield { type: 'text', delta: 'done' };
    },
    async *chat() {},
  };
}

function fastProvider(): LLMProvider {
  const events: LLMStreamEvent[] = [{ type: 'text', delta: 'completed' }];
  const p: LLMProvider = {
    name: 'fast-fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *streamChat() {
      for (const ev of events) yield ev;
    },
    async *chat(messages, opts) {
      for await (const ev of p.streamChat!(messages, opts)) {
        if (ev.type === 'text') yield ev.delta;
      }
    },
  };
  return p;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });
  const releases: Array<() => void> = [];

  try {
    globalAgentRegistry.clear();

    // Simulate an earlier test that dispatches AGENT_TOOL_BACKGROUND_FANOUT_CEILING
    // background agents without a sessionCache (unscoped bucket), then resets via
    // globalAgentRegistry.clear() in afterEach/beforeEach without draining slots.
    const earlierProvider = hangingProvider(releases);
    for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
      const r = await dispatchAgent(
        {
          description: `earlier test worker ${i}`,
          prompt: `work ${i}`,
          subagent_type: 'slot-leak-worker',
          run_in_background: true,
        },
        { resolveAgentDef: () => stubDef, provider: earlierProvider },
      );
      if (r.output.includes('queued for background')) {
        return fail('unexpected-queue-while-filling', { i, output: r.output });
      }
    }

    // Next test resets the registry.
    globalAgentRegistry.clear();

    // Next test dispatches a fresh background agent without sessionCache.
    // If the earlier test's slots leaked across globalAgentRegistry.clear(),
    // this dispatch gets "(queued for background — taskId=...)".
    const nextResult = await dispatchAgent(
      {
        description: 'next test worker',
        prompt: 'verify fresh slot',
        subagent_type: 'slot-leak-worker',
        run_in_background: true,
      },
      { resolveAgentDef: () => stubDef, provider: fastProvider() },
    );

    if (nextResult.output.includes('queued for background')) {
      return fail('slot-leaked-across-registry-clear', {
        ceiling: AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
        output: nextResult.output,
        taskId: nextResult.taskId,
      });
    }

    // Wait briefly for fastProvider's background task to finish, then verify
    // no live background fanout tasks remain after cleanup.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && countLiveBackgroundFanout(globalAgentRegistry.list()) > 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (countLiveBackgroundFanout(globalAgentRegistry.list()) !== 0) {
      return fail('live-task-did-not-drain', {
        live: countLiveBackgroundFanout(globalAgentRegistry.list()),
      });
    }

    // Exercise the actual Bun file-end hook in isolated test processes. The
    // same fixture passes with a drained task and fails only at file end with
    // a reserved slot; do not clear the registry inside the leaking child.
    const fixture = fileURLToPath(new URL('./fixtures/subagent-slot-file-end.test.ts', import.meta.url));
    for (const mode of ['clean', 'leak'] as const) {
      const child = spawnSync(process.execPath, ['test', fixture], {
        cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
        env: { ...process.env, SIM_SLOT_FIXTURE: mode },
        encoding: 'utf8',
        timeout: 30000,
      });
      const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
      if (child.error || child.signal || (mode === 'clean' ? child.status !== 0 || output.includes('SUBAGENT-SLOT-LEAK') :
        child.status !== 1 || !output.includes('(pass) file-end slot fixture') ||
        !output.includes('SUBAGENT-SLOT-LEAK: test file exited with remaining subagent slots') ||
        !/slots=[1-9]\d*/.test(output) || !output.includes('(fail)'))) {
        return fail('file-end-slot-check-failed', { mode, status: child.status, signal: child.signal, error: child.error?.message, output });
      }
    }

    ctx.recorder.event('subagent-slot-leak', {
      ceiling: AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
      nextTaskId: nextResult.taskId,
      queued: false,
    });
    return { ok: true };
  } finally {
    for (const release of releases) release();
    globalAgentRegistry.clear();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUBAGENT-SLOT-LEAK-BETWEEN-TESTS',
    title: 'Clearing the agent registry releases unscoped fan-out slots so later tests do not queue',
    run,
  },
];
