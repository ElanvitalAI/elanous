import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timeout: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-C5555BBE1B1F35322A0CD016-PROOF',
  title: 'Queued agent cancellation preserves fan-out ceiling',
  async run(ctx) {
    const releases: Array<() => void> = [];
    let calls = 0;
    const provider: LLMProvider = {
      name: 'sim-fake', defaultModel: 'sim-fake', available: () => true,
      async *streamChat() {
        calls++;
        await new Promise<void>(resolve => releases.push(resolve));
        yield { type: 'text', delta: 'finished' };
      },
      async *chat() {},
    };
    const sessionCache = new SessionCache();
    const opts = { provider, sessionCache, resolveAgentDef: () => ({ name: 'sim', systemPrompt: 'sim', tools: [] }) };
    const terminal: string[] = [];
    let subscription: { dispose(): void } | undefined;
    // The scene models a root session, not the depth of the process running SimKit.
    const inheritedDepth = process.env.ELANOUS_SUBAGENT_DEPTH;
    process.env.ELANOUS_SUBAGENT_DEPTH = '0';
    try {
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
        const worker = await dispatchAgent({ description: `worker ${i}`, prompt: `work ${i}`, run_in_background: true }, opts);
        if (!worker.background) throw new Error(`worker not started: ${worker.output}`);
      }
      await waitFor(() => calls === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, 'workers started');
      const queued = await dispatchAgent({ description: 'cancel queued', prompt: 'cancel queued', run_in_background: true }, opts);
      subscription = globalAgentRegistry.onTaskDone(task => { if (task.id === queued.taskId) terminal.push(task.state); });
      const pending = globalAgentRegistry.get(queued.taskId)?.state;
      const abort = globalAgentRegistry.abort(queued.taskId);
      await waitFor(() => terminal.length > 0, 'cancellation reported');
      const state = globalAgentRegistry.get(queued.taskId)?.state;
      releases[0]!();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === AGENT_TOOL_BACKGROUND_FANOUT_CEILING - 1, 'slot released');
      const checks = { pending: pending === 'pending', abort: abort === true, terminal: JSON.stringify(terminal) === '["aborted"]', state: state === 'aborted', ceiling: calls === AGENT_TOOL_BACKGROUND_FANOUT_CEILING };
      ctx.recorder.event('queued-cancellation', { checks, calls, terminal, state });
      const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failures.length ? simWorldFailure(`queued cancellation failed: ${failures.join(', ')}`) : { ok: true };
    } finally {
      subscription?.dispose();
      for (const release of releases) release();
      try {
        await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'workers drained');
      } finally {
        if (inheritedDepth === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
        else process.env.ELANOUS_SUBAGENT_DEPTH = inheritedDepth;
      }
    }
  },
}];
