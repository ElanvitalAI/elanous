import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import type { AgentDefinition } from '../../../agent/types.js';
import { bindSubagentOverflow } from '../../../worker/subagent-overflow.js';
import type { SimWorldScenario } from '../types.js';

const definition: AgentDefinition = { name: 'researcher', systemPrompt: 'Research.', tools: [] };
async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-4A82E5FCAEE081C9317CDA39-PROOF',
  title: 'Agent overflow selects the freest host',
  async run(ctx) {
    const releases: Array<() => void> = [];
    let started = 0;
    const provider: LLMProvider = {
      name: 'parked', defaultModel: 'parked', available: () => true,
      async *streamChat() { started++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'local done' }; },
      async *chat() {},
    };
    const sessionCache = new SessionCache();
    const done: string[] = [];
    let sub: { dispose(): void } | undefined;
    const runs: string[] = [];
    let finishRemote: ((value: { ok: boolean; output: string }) => void) | undefined;
    const unrelated = join(ctx.universeRoot, 'unrelated-change.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    bindSubagentOverflow({
      async hosts() { return [{ name: 'worker-a', target: 'child-harness', online: true, freeSlots: 2 }, { name: 'worker-b', target: 'child-harness', online: true, freeSlots: 6 }]; },
      runRemote(env, host) { runs.push(`${host}:${env.prompt}`); return new Promise(resolve => { finishRemote = resolve; }); },
    });
    try {
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
        await dispatchAgent({ description: `local ${i}`, prompt: `local ${i}`, run_in_background: true }, { provider, sessionCache, resolveAgentDef: () => definition });
      }
      await waitFor(() => started === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, 'local slots full');
      sub = globalAgentRegistry.onTaskDone(task => { done.push(`${task.id}:${task.state}:${task.result}`); });
      const before = countSessionBackgroundFanout(sessionCache);
      const result = await dispatchAgent({ description: 'overflow', prompt: 'find the 2026 numbers', run_in_background: true }, { provider, sessionCache, resolveAgentDef: () => definition });
      await waitFor(() => finishRemote !== undefined, 'remote launch');
      const during = countSessionBackgroundFanout(sessionCache);
      finishRemote!({ ok: true, output: 'remote answer' });
      await waitFor(() => done.length > 0, `remote completion ${result.taskId}`).catch(error => { throw new Error(`${error}: state=${JSON.stringify(globalAgentRegistry.get(result.taskId)?.state)} listeners=${JSON.stringify(done)}`); });
      const checks = {
        host: JSON.stringify(runs) === JSON.stringify(['worker-b:find the 2026 numbers']),
        launch: result.background === true && result.output === `(running on worker host worker-b — taskId=${result.taskId})`,
        completion: JSON.stringify(done) === JSON.stringify([`${result.taskId}:done:remote answer`]) && globalAgentRegistry.get(result.taskId)?.state === 'done',
        slots: before > 0 && before === AGENT_TOOL_BACKGROUND_FANOUT_CEILING && during === before && countSessionBackgroundFanout(sessionCache) === before,
        unrelated: readFileSync(unrelated, 'utf8') === 'unrelated pull request change\n',
      };
      ctx.recorder.event('agent-overflow-checks', checks);
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'overflow checks failed', diff: JSON.stringify(checks) };
    } finally {
      sub?.dispose();
      bindSubagentOverflow(null);
      for (const release of releases) release();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'local slots drained');
    }
  },
}];
