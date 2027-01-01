import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { globalAgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider } from '../../../llm.js';
import { setActiveAgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { bindSubagentOverflow } from '../../../worker/subagent-overflow.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1E8E87E1C5421C7F94BF6FFB-PROOF',
  title: 'Broken worker registry blocks agent dispatch',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'blocked-registry-root');
    writeFileSync(root, 'not a directory');
    setActiveAgentWorkerBridge(null);
    setTestStateRoot(root);
    let calls = 0;
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() { calls++; yield { type: 'text', delta: 'unexpected success' }; },
      async *chat() { calls++; yield 'unexpected success'; },
    };
    const before = globalAgentRegistry.list().length;
    let rejected = 0;
    try {
      for (let i = 0; i < 2; i++) {
        try {
          await dispatchAgent({ description: 'proof', prompt: 'must not run' }, {
            provider, awaitResult: true,
            resolveAgentDef: () => ({ name: 'proof', description: 'proof', systemPrompt: 'proof' }),
          });
        } catch { rejected++; }
      }
      const added = globalAgentRegistry.list().length - before;
      ctx.recorder.event('broken-registry', { rejected, calls, added });
      if (rejected !== 2 || calls !== 0 || added !== 0) {
        return simWorldFailure(`broken registry: expected 2 rejections, 0 provider calls, 0 tasks; got ${rejected}, ${calls}, ${added}`);
      }
      return { ok: true };
    } finally {
      setActiveAgentWorkerBridge(null);
      setTestStateRoot(null);
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-63588-PROOF',
  title: 'Broken worker registry blocks heavy remote agent dispatch',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'blocked-remote-registry-root');
    writeFileSync(root, 'not a directory');
    setActiveAgentWorkerBridge(null);
    setTestStateRoot(root);
    let remoteCalls = 0;
    bindSubagentOverflow({
      async hosts() { return [{ name: 'remote', target: 'child-harness', online: true, freeSlots: 1 }]; },
      async runRemote() { remoteCalls++; return { ok: true, output: 'unexpected' }; },
    });
    const before = globalAgentRegistry.list().length;
    let rejected = 0;
    try {
      for (let i = 0; i < 2; i++) {
        try {
          await dispatchAgent({ description: 'proof', prompt: 'must not run', budget_minutes: 30 }, {});
        } catch { rejected++; }
      }
      const added = globalAgentRegistry.list().length - before;
      ctx.recorder.event('broken-remote-registry', { rejected, remoteCalls, added });
      if (rejected !== 2 || remoteCalls !== 0 || added !== 0) {
        return simWorldFailure(`broken remote registry: expected 2 rejections, 0 remote calls, 0 tasks; got ${rejected}, ${remoteCalls}, ${added}`);
      }
      return { ok: true };
    } finally {
      bindSubagentOverflow(null);
      setActiveAgentWorkerBridge(null);
      setTestStateRoot(null);
    }
  },
}];
