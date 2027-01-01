import type { LLMProvider } from '../../../llm.js';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { setActiveAgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65791-PROOF',
  title: 'Foreground dispatch returns streamed text when its observer throws',
  async run(ctx) {
    const provider: LLMProvider = {
      name: 'fake',
      defaultModel: 'fake',
      available: () => true,
      async *streamChat() { yield { type: 'text', delta: 'streamed answer' }; },
      async *chat() { yield 'streamed answer'; },
    };
    const seen: string[] = [];
    const depth = process.env.ELANOUS_SUBAGENT_DEPTH;
    const runtime = process.env.ELANOUS_RUNTIME_ROOT;
    process.env.ELANOUS_SUBAGENT_DEPTH = '0';
    process.env.ELANOUS_RUNTIME_ROOT = runtimeRoot.shippedCodeRoot;
    setTestStateRoot(ctx.universeRoot);
    setActiveAgentWorkerBridge(null);
    try {
      const result = await dispatchAgent(
        { description: 'stream text', prompt: 'respond', subagent_type: 'worker-probe' },
        {
          provider,
          resolveAgentDef: () => ({ name: 'worker-probe', systemPrompt: 'Respond tersely.' }),
          awaitResult: true,
          onChildText: delta => { seen.push(delta); throw new Error('observer failed'); },
        },
      );
      ctx.recorder.event('foreground-observer-error-isolated', { seen, output: result.output });
      if (JSON.stringify(seen) !== '["streamed answer"]') {
        return simWorldFailure('observer did not receive streamed text exactly once', JSON.stringify(seen));
      }
      if (result.output !== 'streamed answer') {
        return simWorldFailure('foreground dispatch did not return streamed text', result.output);
      }
      return { ok: true };
    } finally {
      setActiveAgentWorkerBridge(null);
      setTestStateRoot(null);
      if (depth === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
      else process.env.ELANOUS_SUBAGENT_DEPTH = depth;
      if (runtime === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = runtime;
    }
  },
}];
