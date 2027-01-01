import { globalAgentRegistry } from '../../../agent/registry.js';
import type { AgentDefinition } from '../../../agent/types.js';
import type { LLMProvider } from '../../../llm.js';
import { SessionCache } from '../../../session/cache.js';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { bindSubagentOverflow } from '../../../worker/subagent-overflow.js';
import type { SimWorldScenario } from '../types.js';

const def: AgentDefinition = { name: 'researcher', systemPrompt: 'Research.', tools: [] };
async function waitFor(predicate: () => boolean, label = "drain"): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for agent: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-D702D797634EBB3A18C9E97B-PROOF',
  title: 'Remote overflow crash yields one host-labelled error task',
  async run(ctx) {
    const releases: Array<() => void> = [];
    const cache = new SessionCache();
    const events: Array<{ id: string; state: string; result: string | undefined }> = [];
    const provider: LLMProvider = {
      name: 'parked', defaultModel: 'parked', available: () => true,
      async *streamChat() { await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'local done' }; },
      async *chat() {},
    };
    let subscription: { dispose(): void } | undefined;
    let rejectRemote: ((error: Error) => void) | undefined;
    bindSubagentOverflow({
      async hosts() { return [{ name: 'worker-b', target: 'child-harness', online: true, freeSlots: 6 }]; },
      runRemote() { return new Promise((_resolve, reject) => { rejectRemote = reject; }); },
    });
    try {
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
        await dispatchAgent({ description: `local ${i}`, prompt: `local ${i}`, run_in_background: true }, { provider, sessionCache: cache, resolveAgentDef: () => def, cwd: ctx.universeRoot });
      }
      await waitFor(() => releases.length === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, `local ${releases.length}`);
      const task = await dispatchAgent({ description: 'overflow', prompt: 'remote work', run_in_background: true }, { provider, sessionCache: cache, resolveAgentDef: () => def, cwd: ctx.universeRoot });
      await waitFor(() => !!rejectRemote, `remote ${task.output}`);
      subscription = globalAgentRegistry.onTaskDone(t => { events.push({ id: t.id, state: t.state, result: t.result }); });
      rejectRemote!(new Error('exit 1 · out of memory'));
      await waitFor(() => events.length > 0 || globalAgentRegistry.get(task.taskId)?.state === 'error', 'events');
      await new Promise(resolve => setTimeout(resolve, 50));
      const observed = events.map(e => `${e.id}:${e.state}:${e.result}`);
      ctx.recorder.event('remote-crash', { observed, taskId: task.taskId });
      const expected = `${task.taskId}:error:child crashed on worker-b: exit 1 · out of memory`;
      if (observed.length !== 1 || observed[0] !== expected || globalAgentRegistry.get(task.taskId)?.state !== 'error') {
        return { ok: false, reason: 'remote crash must yield exactly one host-labelled error task', diff: JSON.stringify({ observed, task: globalAgentRegistry.get(task.taskId) }) };
      }
      return { ok: true };
    } finally {
      subscription?.dispose();
      bindSubagentOverflow(null);
      releases.forEach(release => release());
      await waitFor(() => countSessionBackgroundFanout(cache) === 0);
      globalAgentRegistry.clear();
    }
  },
}];
