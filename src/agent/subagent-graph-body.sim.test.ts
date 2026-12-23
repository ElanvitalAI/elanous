// SUBAGENT-GRAPH-BODY sim (대표 12-04 00:23 «서브에이전트 안에서도 작업을 할 때 그래프를 이용해서 진행할 수 있지 않나요?») — a real eln
// subagent (AgentRegistry.spawn → runAgent) with a fake brain: a structured task runs its body as the subagent-body graph
// (work · route decision · verify) and leaves a graph run; a plain question keeps the tool loop and leaves none.
// The isolated state root comes from the test preload (test/preload-isolation.ts). Expectations are literals.
import { mkdirSync, renameSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { AgentRegistry } from './registry.js';
import type { LLMProvider, LLMStreamEvent } from '../llm.js';
import { graphRunEventLedgerPath } from '../graph-runner/graph-run-event-ledger.js';
import { listGraphRuns } from '../graph-runner/runner.js';
import { getTestStateRoot } from '../nexus/paths.js';

function fakeBrain(rounds: LLMStreamEvent[][]): LLMProvider {
  let call = 0;
  return {
    name: 'fake', defaultModel: 'fake-model', available: () => true,
    async *streamChat() { for (const ev of rounds[call++] ?? [{ type: 'text', delta: 'nothing more' } as LLMStreamEvent]) yield ev; },
    async *chat() { /* unused */ },
  };
}

const edit = (n: number): LLMStreamEvent[] => [{ type: 'tool_call', id: `c${n}`, name: 'Edit', args: { file: `src/f${n}.ts` } } as LLMStreamEvent];
const say = (text: string): LLMStreamEvent[] => [{ type: 'text', delta: text } as LLMStreamEvent];

async function spawn(prompt: string, rounds: LLMStreamEvent[][]) {
  const edited: string[] = [];
  const { task, events } = new AgentRegistry().spawn({
    definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
    prompt,
    tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }],
    dispatchTool: async (_name, args) => { edited.push(String(args.file)); return 'ok'; },
    provider: fakeBrain(rounds),
  });
  for await (const _ of events) { /* drain */ }
  return { task, edited };
}

const bodyRuns = () => listGraphRuns().runs.filter((r) => r.graphId === 'subagent-body');

describe('SUBAGENT-GRAPH-BODY — an eln subagent runs a structured task as a graph', () => {
  test('structured task: interim report → continue inside (work node again) → declared output verified → done, one graph run', async () => {
    const before = bodyRuns().length;
    const { task, edited } = await spawn('1. edit f1\n2. edit f2\n3. write the report\nOutputs: report.md', [
      edit(1), say('Edited f1 — still working on it.'),
      edit(2), say('Edited f1 and f2. report.md written.'),
    ]);
    expect([task.state, edited, task.result]).toEqual(['done', ['src/f1.ts', 'src/f2.ts'], 'Edited f1 and f2. report.md written.']);
    const runs = bodyRuns();
    expect(runs.length).toBe(before + 1);
    const run = runs.find((r) => (r.input as { task?: string } | undefined)?.task === task.id)!;
    expect(run.path).toEqual(['work', 'tools', 'work', 'route', 'work', 'tools', 'work', 'route', 'verify', 'done']);
    expect(run.nodes.filter((n) => n.nodeId === 'route').map((n) => JSON.parse(String(n.output ?? '{}')).choice)).toEqual(['continue', 'verify']);
  });

  test('plain question: the tool loop, no graph run', async () => {
    const before = bodyRuns().length;
    const { task } = await spawn('What does src/f1.ts export?', [say('It exports f1.')]);
    expect([task.state, task.result]).toEqual(['done', 'It exports f1.']);
    expect(bodyRuns().length).toBe(before);
  });

  test('ledger write failure during tool batch surfaces graph body error and EISDIR in task.result', async () => {
    let edits = 0;
    const { task, events } = new AgentRegistry().spawn({
      definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
      prompt: '1. edit f1\n2. edit f2\n3. summarize',
      tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }],
      dispatchTool: async () => {
        edits++;
        if (edits === 1) {
          const run = bodyRuns().find((r) => (r.input as { task?: string } | undefined)?.task === task.id)!;
          const ledgerPath = graphRunEventLedgerPath(getTestStateRoot() ?? process.env.ELANOUS_STATE_DIR!, run.graphId, run.runId);
          renameSync(ledgerPath, `${ledgerPath}.backup`);
          mkdirSync(ledgerPath);
        }
        return 'ok';
      },
      provider: fakeBrain([edit(1), say('Edited f1, still working on it.'), edit(2), say('All done.')]),
    });
    for await (const _ of events) { /* drain */ }
    expect(edits).toBe(1);
    expect(task.state).toBe('done');
    expect(task.result).toContain('graph body error:');
    expect(task.result).toContain('EISDIR');
  });
});
