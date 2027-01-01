import { dispatchAgent } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { AgentDefinition } from '../../../agent/types.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

const definition: AgentDefinition = { name: 'researcher', systemPrompt: 'Research.', tools: [] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-57B7083110-REST-OPEN',
  title: 'Agent default waits and overflow remains explicit',
  async run(ctx) {
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() { yield { type: 'text', delta: 'completed answer' }; },
      async *chat() {},
    };
    const opts = { provider, sessionCache: new SessionCache(), resolveAgentDef: () => definition };
    try {
      const result = await dispatchAgent({ description: 'default mode', prompt: 'answer' }, opts);
      const background = await dispatchAgent({ description: 'explicit background', prompt: 'another answer', run_in_background: true }, opts);
      const checks = {
        synchronous: result.output === 'completed answer' && result.background !== true,
        explicitBackground: background.background === true && background.output === `(running in background — taskId=${background.taskId})`,
      };
      ctx.recorder.event('agent-mode-checks', checks);
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'agent mode checks failed', diff: JSON.stringify(checks) };
    } finally {
      globalAgentRegistry.clear();
    }
  },
}];
