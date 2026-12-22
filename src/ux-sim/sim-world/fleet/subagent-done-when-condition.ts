// Done-when: finished work whose answer does not repeat the «Done when» sentence ends done, and a declared file name is still checked.
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-DONE-WHEN-CONDITION',
  title: 'A subagent that finished its cell is not failed for wording its answer differently from the condition',
  async run(ctx) {
    const previous = getTestStateRoot(), state = join(ctx.universeRoot, 'state');
    setTestStateRoot(state);
    try {
      const ask = async (doneWhen: string, ...answers: string[]) => {
        const rounds: LLMStreamEvent[][] = [[{ type: 'tool_call', id: 'e', name: 'Edit', args: { file: 'f.ts' } } as LLMStreamEvent],
          ...answers.map(delta => [{ type: 'text', delta } as LLMStreamEvent])];
        const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true,
          async *streamChat() { for (const event of rounds.shift() ?? []) yield event; }, async *chat() { /* unused */ } };
        const { task, events } = new AgentRegistry().spawn({ definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
          prompt: `1. edit f.ts\n2. test it\n3. commit\nDone when: ${doneWhen}`, provider,
          tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }], dispatchTool: async () => 'ok' });
        for await (const _ of events) { /* drain */ }
        const run = listGraphRuns(state).runs.find(r => (r.input as { task?: string } | undefined)?.task === task.id);
        return [task.result, run?.path.filter(n => n === 'verify').length, run?.path.at(-1)];
      };
      const got = [await ask('a path outside the tree is an L3 risk, and a test proves it.', '수정하고 시험까지 통과했습니다.'),
        await ask('report.md', 'Edited f.ts.', 'Edited f.ts and wrote report.md.')];
      const want = [['수정하고 시험까지 통과했습니다.', 1, 'done'], ['Edited f.ts and wrote report.md.', 2, 'done']];
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'finished work was judged by its wording', diff: JSON.stringify({ got, want }) };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
