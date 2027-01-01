import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import type { LLMProvider } from '../../../llm.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import type { AgentDefinition } from '../../../agent/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-9C9FCCE7B52CD5E286F5278B-PROOF',
  title: 'First child can delegate but its grandchild cannot recurse',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated change\n');
    let names: string[] = [];
    const provider: LLMProvider = {
      name: 'capture', defaultModel: 'd', available: () => true,
      async *streamChat(_messages, opts) {
        names = (opts?.tools ?? []).map(tool => tool.name);
        yield { type: 'text', delta: 'done' };
      },
      async *chat() {},
    };
    const hostTools: LLMToolSpec[] = ['Bash', 'Read', 'Agent'].map(name => ({
      name, description: name, parameters: { type: 'object' },
    }));
    const def: AgentDefinition = { name: 'value-investor', systemPrompt: 'test', tools: ['Bash', 'Read', 'Agent'] };
    const options = { provider, hostTools, dispatchTool: async () => 'ok', resolveAgentDef: () => def };
    await dispatchAgent({ description: 'child', prompt: 'p', run_in_background: false }, options);
    const child = [...names];
    await dispatchAgent({ description: 'grandchild', prompt: 'p', run_in_background: false }, { ...options, parentTaskId: 'parent-task' });
    const grandchild = [...names];
    ctx.recorder.event('agent.nesting.checked', { child, grandchild });
    assert.ok(child.includes('Bash'), 'child has Bash');
    assert.ok(child.includes('Read'), 'child has Read');
    assert.ok(child.includes('Agent'), 'child may call Agent');
    assert.ok(!grandchild.includes('Agent'), 'grandchild cannot recurse');
    assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated change\n', 'unrelated change remains intact');
    return { ok: true };
  },
}];
