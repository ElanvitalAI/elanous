// Done-when 1: A structured subagent performs both requested tool edits and returns the declared report after an interim answer.
// Done-when 2: Its persisted subagent-body graph visits work, route, work, route, verify, done; route chooses continue then verify.
// Done-when 3: A simple question returns its answer without creating a subagent-body graph run.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

function fakeBrain(rounds: LLMStreamEvent[][]): LLMProvider {
  let call = 0;
  return {
    name: 'fake', defaultModel: 'fake-model', available: () => true,
    async *streamChat() { for (const event of rounds[call++] ?? [{ type: 'text', delta: 'nothing more' } as LLMStreamEvent]) yield event; },
    async *chat() { /* unused */ },
  };
}
const edit = (file: string): LLMStreamEvent[] => [{ type: 'tool_call', id: file, name: 'Edit', args: { file } } as LLMStreamEvent];
const say = (text: string): LLMStreamEvent[] => [{ type: 'text', delta: text } as LLMStreamEvent];
const same = (name: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null =>
  JSON.stringify(got) === JSON.stringify(want) ? null : { ok: false, reason: name, diff: `${name}: got ${JSON.stringify(got)}; want ${JSON.stringify(want)}` };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-GRAPH-BODY',
  title: 'Structured subagent graph execution continues to verified completion while simple questions use the tool loop',
  async run(ctx) {
    const previousRoot = getTestStateRoot();
    const stateRoot = join(ctx.universeRoot, 'state');
    setTestStateRoot(stateRoot);
    try {
      const root = join(ctx.universeRoot, 'device');
      mkdirSync(root, { recursive: true });
      async function spawn(prompt: string, rounds: LLMStreamEvent[][]) {
        const { task, events } = new AgentRegistry().spawn({
          definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
          prompt, provider: fakeBrain(rounds),
          tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }],
          dispatchTool: async (_name, args) => {
            const file = String(args.file);
            if (file !== 'f1.txt' && file !== 'f2.txt') throw new Error('unexpected file');
            writeFileSync(join(root, file), `edited ${file}`);
            return 'ok';
          },
        });
        const types: string[] = [];
        for await (const event of events) types.push(event.type);
        ctx.recorder.event('agent-events', { task: task.id, types, state: task.state });
        return task;
      }
      const runs = () => listGraphRuns(stateRoot).runs;
      const structured = await spawn('1. edit f1\n2. edit f2\n3. write the report\nOutputs: report.md', [
        edit('f1.txt'), say('Edited f1 — still working on it.'),
        edit('f2.txt'), say('Edited f1 and f2. report.md written.'),
      ]);
      const graph = runs().find((r) => (r.input as { task?: string } | undefined)?.task === structured.id);
      const files = ['f1.txt', 'f2.txt'].map((f) => { try { return readFileSync(join(root, f), 'utf8'); } catch { return null; } });
      const choices = graph?.nodes.flatMap((n) => {
        try { const choice = JSON.parse(String(n.output ?? '{}')).choice; return choice ? [choice] : []; } catch { return []; }
      });
      ctx.recorder.event('structured-graph', { state: structured.state, result: structured.result, files, path: graph?.path, choices });
      const check1 = same('structured task did not finish both edits and report', [structured.state, structured.result, files],
        ['done', 'Edited f1 and f2. report.md written.', ['edited f1.txt', 'edited f2.txt']]);
      const check2 = same('structured graph path or decisions missing', [graph?.graphId, graph?.path, choices],
        ['subagent-body', ['work', 'route', 'work', 'route', 'verify', 'done'], ['continue', 'verify']]);
      const before = runs().length;
      const simple = await spawn('What does f1 export?', [say('It exports f1.')]);
      const after = runs().length;
      ctx.recorder.event('simple-question', { state: simple.state, result: simple.result, before, after });
      const check3 = same('simple question did not stay in tool loop', [simple.state, simple.result, after - before], ['done', 'It exports f1.', 0]);
      return check1 ?? check2 ?? check3 ?? { ok: true };
    } finally {
      setTestStateRoot(previousRoot ?? null);
    }
  },
}];
