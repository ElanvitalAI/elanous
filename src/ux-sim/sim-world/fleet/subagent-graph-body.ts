// Done-when 1: A structured subagent performs both requested tool edits and returns the declared report after an interim answer.
// Done-when 2: Its persisted subagent-body graph visits work, tools, work, route, work, tools, work, route, verify, done; route chooses continue then verify.
// Done-when 3: A simple question executes a tool without creating a subagent-body graph run.
// Done-when 4: Lifecycle events survive on disk, and an unwritable event ledger surfaces an incomplete result.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentTask } from '../../../agent/types.js';
import { AgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { graphRunEventLedgerPath, readGraphRunEvents } from '../../../graph-runner/graph-run-event-ledger.js';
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
const edit = (...files: string[]): LLMStreamEvent[] => files.map((file) => ({ type: 'tool_call', id: file, name: 'Edit', args: { file } }));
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
    const workers = new WorkerRegistryStore(join(ctx.universeRoot, 'workers.sqlite'));
    try {
      const root = join(ctx.universeRoot, 'device');
      mkdirSync(root, { recursive: true });
      const registry = new AgentRegistry();
      const parent = registry.register({ name: 'parent', systemPrompt: 'Own the delegated task.' }, 'Delegate an edit.');
      const bridge = new AgentWorkerBridge({ store: workers });
      const lease = bridge.spawnLeasedCapsule({
        agentId: 'parent-worker', cellId: ctx.scenarioId, head: 'synthetic-head', capsuleId: parent.id,
        goal: parent.prompt, stopHandler: () => { registry.abortCascade(parent.id); },
      });
      async function spawn(prompt: string, rounds: LLMStreamEvent[][], onEdit?: (task: AgentTask) => void) {
        const { task, events } = registry.spawn({
          definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
          prompt, provider: fakeBrain(rounds), parentTaskId: parent.id, parentSessionId: 'sim-session',
          tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }],
          dispatchTool: async (_name, args) => {
            const file = String(args.file);
            if (file !== 'f1.txt' && file !== 'f2.txt' && file !== 'report.md') throw new Error('unexpected file');
            writeFileSync(join(root, file), `edited ${file}`);
            onEdit?.(task);
            return 'ok';
          },
        });
        const types: string[] = [];
        for await (const event of events) types.push(event.type);
        ctx.recorder.event('agent-events', { task: task.id, types, state: task.state });
        return task;
      }
      const runs = () => listGraphRuns(stateRoot).runs;
      // Put the structured instructions after a large, synthetic document.
      const largeInput = 'Synthetic project context. '.repeat(4096);
      const toolOwners: Array<string | undefined> = [];
      const runFor = (task: AgentTask) => runs().find((run) => (run.input as { task?: string } | undefined)?.task === task.id);
      const structured = await spawn(`${largeInput}\n1. edit f1\n2. edit f2\n3. write the report\nOutputs: report.md`, [
        edit('f1.txt'), say('Edited f1 — still working on it.'),
        edit('f2.txt', 'report.md'), say('Edited f1 and f2. report.md written.'),
      ], (task) => {
        const run = runFor(task);
        const events = run ? readGraphRunEvents(graphRunEventLedgerPath(stateRoot, run.graphId, run.runId)) : [];
        toolOwners.push(events.filter((event) => event.type === 'node-start').at(-1)?.source.nodeId);
      });
      const graph = runFor(structured);
      const files = ['f1.txt', 'f2.txt', 'report.md'].map((f) => { try { return readFileSync(join(root, f), 'utf8'); } catch { return null; } });
      const choices = graph?.nodes.flatMap((n) => {
        try { const choice = JSON.parse(String(n.output ?? '{}')).choice; return choice ? [choice] : []; } catch { return []; }
      });
      ctx.recorder.event('structured-graph', { state: structured.state, result: structured.result, files, path: graph?.path, choices });
      const check1 = same('structured task did not finish both edits and report', [structured.state, structured.result, files],
        ['done', 'Edited f1 and f2. report.md written.', ['edited f1.txt', 'edited f2.txt', 'edited report.md']]);
      const check2 = same('structured graph path or decisions missing', [graph?.graphId, graph?.path, choices],
        ['subagent-body', ['work', 'tools', 'work', 'route', 'work', 'tools', 'work', 'route', 'verify', 'done'], ['continue', 'verify']]);
      const ledger = graph ? readGraphRunEvents(graphRunEventLedgerPath(stateRoot, graph.graphId, graph.runId)) : [];
      const completedNodes = ledger.filter((event) => event.type === 'node-end').map((event) => event.source.nodeId);
      ctx.recorder.event('graph-event-ledger', { status: graph?.status, completedNodes });
      const checkLedger = same('graph completion was not recorded in the event ledger', [graph?.status, completedNodes],
        ['done', ['work', 'tools', 'work', 'route', 'work', 'tools', 'work', 'route', 'verify', 'done']]);
      const graphParent = (graph?.input as { parentTask?: string } | undefined)?.parentTask;
      const leaseOwner = workers.getWorker(lease.row.id)?.owner;
      ctx.recorder.event('parent-capsule', { graphParent, leaseOwner, toolOwners, leaseCount: workers.listWorkers().length });
      const checkParent = same('code nodes did not use the parent capsule lease', [toolOwners, graphParent, leaseOwner, workers.listWorkers().length],
        [['tools', 'tools', 'tools'], parent.id, parent.id, 1]);
      const before = runs().length;
      let simpleEdits = 0;
      const simple = await spawn('What does f1 export?', [edit('f1.txt'), say('It exports f1.')], () => { simpleEdits++; });
      const after = runs().length;
      ctx.recorder.event('simple-question', { state: simple.state, result: simple.result, before, after, simpleEdits });
      const check3 = same('simple question did not stay in tool loop', [simple.state, simple.result, after - before, simpleEdits], ['done', 'It exports f1.', 0, 1]);
      const empty = await spawn('', [say('Please provide a task.')]);
      ctx.recorder.event('empty-task', { state: empty.state, result: empty.result });
      const checkEmpty = same('empty task result missing', [empty.state, empty.result, runs().length - after],
        ['done', 'Please provide a task.', 0]);

      let attemptedEdits = 0;
      const failed = await spawn('1. edit f1\n2. edit f2\n3. summarize', [
        edit('f1.txt'), say('Edited f1, still working on it.'), edit('f2.txt'), say('All done.'),
      ], (task) => {
        attemptedEdits++;
        if (attemptedEdits !== 1) return;
        const active = runFor(task);
        if (!active) throw new Error('Missing active graph for fault injection');
        const path = graphRunEventLedgerPath(stateRoot, active.graphId, active.runId);
        renameSync(path, `${path}.backup`);
        mkdirSync(path);
      });
      const surfaced = failed.result?.includes('graph body error:') && failed.result.includes('EISDIR');
      const failedStatus = runFor(failed)?.status;
      ctx.recorder.event('ledger-write-failure', { surfaced, attemptedEdits, failedStatus, result: failed.result });
      const checkFailure = same('ledger failure was swallowed or retried', [surfaced, attemptedEdits, failedStatus], [true, 1, 'failed']);
      let revokedEdits = 0;
      const revoked = await spawn('1. edit f1\n2. edit f2\n3. summarize', [edit('f1.txt'), edit('f2.txt'), say('Done.')], () => {
        revokedEdits++;
        bridge.stopWorker(lease.row.id, 'Synthetic lease revoked', { requesterOwner: parent.id });
      });
      ctx.recorder.event('parent-lease-revoked', { state: revoked.state, revokedEdits, graphStatus: runFor(revoked)?.status });
      const checkRevoked = same('revoked parent lease did not stop the child graph', [revoked.state, revokedEdits, runFor(revoked)?.status],
        ['aborted', 1, 'failed']);
      return check1 ?? check2 ?? checkLedger ?? checkParent ?? check3 ?? checkEmpty ?? checkFailure ?? checkRevoked ?? { ok: true };
    } finally {
      workers.close();
      setTestStateRoot(previousRoot ?? null);
    }
  },
}];
