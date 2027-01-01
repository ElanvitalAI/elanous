// CAUSE-ELSEWHERE-A83CB2CAC6 — clear in src/agent/registry.ts preserves task-completion notification subscriber
import { globalAgentRegistry } from '../../../agent/registry.js';
import { globalTaskNotificationQueue } from '../../../agent/task-notification.js';
import type { AgentDefinition } from '../../../agent/types.js';
import type { LLMProvider } from '../../../llm.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const workerDef: AgentDefinition = {
  name: 'cause-elsewhere-worker',
  systemPrompt: 'Synthetic worker for CAUSE-ELSEWHERE-A83CB2CAC6.',
};

function makeFakeProvider(text: string): LLMProvider {
  return {
    name: 'fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *streamChat() {
      yield { type: 'text', delta: text };
    },
    async *chat() {
      yield text;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-A83CB2CAC6',
    title: 'clear in src/agent/registry.ts preserves task-completion notification subscriber',
    async run(ctx) {
      const prevLlmMode = process.env.ELANOUS_LLM_MODE;
      process.env.ELANOUS_LLM_MODE = 'real';
      try {
        // Simulate an earlier test file isolating itself via globalAgentRegistry.clear()
        // without calling rewireGlobalTaskNotifications().
        globalTaskNotificationQueue.clear();
        globalAgentRegistry.clear();

        // C1 + U1: background dispatch through the shipped Agent tool still delivers
        // its completion notification to globalTaskNotificationQueue after clear().
        const bgResult = await dispatchAgent(
          {
            description: 'bg completion after clear',
            prompt: 'produce background result',
            run_in_background: true,
          },
          {
            parentSessionId: 'cause-elsewhere-bg-session',
            resolveAgentDef: () => workerDef,
            provider: makeFakeProvider('worker-result-literal'),
          },
        );
        if (!bgResult.taskId || bgResult.taskId === 'background-fanout-limit') {
          return simWorldFailure('bg-spawn-failed', JSON.stringify(bgResult));
        }

        // source: test/pfc-task-notification.test.ts (async background runner drain)
        const deadline = Date.now() + 2000;
        while (!globalTaskNotificationQueue.has(bgResult.taskId) && Date.now() < deadline) {
          // Wait for the background runner's async event loop to emit terminal notification.
          await new Promise((resolve) => setTimeout(resolve, 5));
        }

        const drainedBg = globalTaskNotificationQueue.drainForParentSession('cause-elsewhere-bg-session');
        if (drainedBg.length !== 1 || drainedBg[0]!.taskId !== bgResult.taskId || drainedBg[0]!.output !== 'worker-result-literal') {
          return simWorldFailure(
            'task-completion-notification-missing-after-clear',
            JSON.stringify({ expectedTaskId: bgResult.taskId, expectedOutput: 'worker-result-literal', drainedBg }),
          );
        }

        // E1: foreground tasks still do NOT enqueue notifications, and clear() still drops tasks.
        const fgHandle = globalAgentRegistry.spawn({
          definition: workerDef,
          prompt: 'produce foreground result',
          parentSessionId: 'cause-elsewhere-fg-session',
          provider: makeFakeProvider('fg-result-literal'),
        });
        for await (const _ev of fgHandle.events) { void _ev; }
        if (fgHandle.task.state !== 'done' || fgHandle.task.result !== 'fg-result-literal') {
          return simWorldFailure('fg-task-state-mismatch', JSON.stringify({ state: fgHandle.task.state, result: fgHandle.task.result }));
        }
        const drainedFg = globalTaskNotificationQueue.drainForParentSession('cause-elsewhere-fg-session');
        if (drainedFg.length !== 0) {
          return simWorldFailure('fg-task-unexpectedly-enqueued', JSON.stringify(drainedFg));
        }

        let clearFired = 0;
        const clearSub = globalAgentRegistry.onClear(() => { clearFired += 1; });
        try {
          globalAgentRegistry.clear();
        } finally {
          clearSub.dispose();
        }
        if (globalAgentRegistry.size !== 0 || clearFired !== 1) {
          return simWorldFailure('clear-did-not-reset-tasks-or-notify-onClear', JSON.stringify({ size: globalAgentRegistry.size, clearFired }));
        }

        ctx.recorder.event('cause-elsewhere-verified', {
          bgTaskId: bgResult.taskId,
          bgOutput: drainedBg[0]!.output,
          fgState: fgHandle.task.state,
          clearFired,
        });
        return { ok: true };
      } finally {
        globalTaskNotificationQueue.clear();
        globalAgentRegistry.clear();
        if (prevLlmMode === undefined) delete process.env.ELANOUS_LLM_MODE;
        else process.env.ELANOUS_LLM_MODE = prevLlmMode;
      }
    },
  },
];
