import type { LLMProvider } from '../../../llm.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { setActiveAgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-770FD6D8BBA8BA00A0F39C24-PROOF',
  title: 'Foreground text survives a failing observer',
  async run(ctx) {
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() { yield { type: 'text', delta: 'streamed answer' }; },
      async *chat() { yield 'streamed answer'; },
    };
    const seen: string[] = [];
    const depth = process.env.ELANOUS_SUBAGENT_DEPTH;
    process.env.ELANOUS_SUBAGENT_DEPTH = '0';
    setTestStateRoot(ctx.universeRoot);
    setActiveAgentWorkerBridge(null);
    try {
      const result = await dispatchAgent(
        { description: 'stream text', prompt: 'respond', subagent_type: 'worker-probe' },
        {
          provider, resolveAgentDef: () => ({ name: 'worker-probe', systemPrompt: 'Respond tersely.' }),
          awaitResult: true,
          onChildText: delta => { seen.push(delta); throw new Error('observer failed'); },
        },
      );
      ctx.recorder.event('foreground-observer', { seen, output: result.output });
      if (JSON.stringify(seen) !== '["streamed answer"]' || !result.output.includes('streamed answer')) {
        return simWorldFailure('foreground text not forwarded', JSON.stringify({ seen, output: result.output }));
      }
      return { ok: true };
    } finally {
      setActiveAgentWorkerBridge(null);
      setTestStateRoot(null);
      if (depth === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
      else process.env.ELANOUS_SUBAGENT_DEPTH = depth;
    }
  },
}];
