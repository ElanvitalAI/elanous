// SUBAGENT-GRAPH-BODY-LEDGER-SCENE-RED — Subagent graph body surfaces ledger write failures with reason in parent-readable result
// Done-when 1: Healthy structured subagent completes with declared result and graph status 'done'.
// Done-when 2: Unwritable event ledger (EISDIR) during tool batch surfaces '[subagent incomplete · reason: graph body error: ... EISDIR' in parent-readable task.result without retrying.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import type { AgentTask } from '../../../agent/types.js';
import { graphRunEventLedgerPath } from '../../../graph-runner/graph-run-event-ledger.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

function fakeBrain(rounds: LLMStreamEvent[][]): LLMProvider {
  let call = 0;
  return {
    name: 'fake', defaultModel: 'fake-model', available: () => true,
    async *streamChat() { for (const event of rounds[call++] ?? [{ type: 'text', delta: 'nothing more' } as LLMStreamEvent]) yield event; },
    async *chat() { /* unused */ },
  };
}

const edit = (file: string): LLMStreamEvent[] => [{ type: 'tool_call', id: file, name: 'Edit', args: { file } }];
const say = (text: string): LLMStreamEvent[] => [{ type: 'text', delta: text } as LLMStreamEvent];
const same = (name: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null =>
  JSON.stringify(got) === JSON.stringify(want) ? null : { ok: false, reason: name, diff: `${name}: got ${JSON.stringify(got)}; want ${JSON.stringify(want)}` };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-GRAPH-BODY-LEDGER-SCENE-RED',
    title: 'Subagent graph body surfaces ledger write failures with reason in parent-readable result',
    async run(ctx) {
      const previousRoot = getTestStateRoot();
      const stateRoot = join(ctx.universeRoot, 'state');
      setTestStateRoot(stateRoot);
      try {
        const workDir = join(ctx.universeRoot, 'device');
        mkdirSync(workDir, { recursive: true });
        const registry = new AgentRegistry();
        const parent = registry.register({ name: 'parent', systemPrompt: 'Own the delegated task.' }, 'Delegate work.');

        async function spawn(prompt: string, rounds: LLMStreamEvent[][], onEdit?: (task: AgentTask) => void) {
          const { task, events } = registry.spawn({
            definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
            prompt, provider: fakeBrain(rounds), parentTaskId: parent.id, parentSessionId: 'sim-session',
            tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }],
            dispatchTool: async (_name, args) => {
              const file = String(args.file);
              writeFileSync(join(workDir, file), `edited ${file}`);
              onEdit?.(task);
              return 'ok';
            },
          });
          for await (const _ of events) { /* drain */ }
          return task;
        }

        const runFor = (task: AgentTask) =>
          listGraphRuns(stateRoot).runs.find((run) => (run.input as { task?: string } | undefined)?.task === task.id);

        const healthy = await spawn('1. edit a\n2. edit b\n3. report\nOutputs: report.md', [
          edit('a.txt'), say('Edited a, continuing.'),
          edit('b.txt'), say('Edited a and b. report.md ready.'),
        ]);
        const healthyCheck = same('healthy structured subagent did not complete',
          [healthy.state, healthy.result, runFor(healthy)?.status],
          ['done', 'Edited a and b. report.md ready.', 'done']);

        let editsOnFailure = 0;
        const failed = await spawn('1. edit f1\n2. edit f2\n3. summarize', [
          edit('f1.txt'), say('Edited f1.'), edit('f2.txt'), say('All done.'),
        ], (task) => {
          editsOnFailure++;
          if (editsOnFailure !== 1) return;
          const active = runFor(task);
          if (!active) throw new Error('Missing active graph for ledger fault injection');
          const ledgerPath = graphRunEventLedgerPath(stateRoot, active.graphId, active.runId);
          renameSync(ledgerPath, `${ledgerPath}.backup`);
          mkdirSync(ledgerPath);
        });

        const hasIncompletePrefix = failed.result?.includes('[subagent incomplete · reason: graph body error:') ?? false;
        const hasEisdirReason = failed.result?.includes('EISDIR') ?? false;
        const failedGraphStatus = runFor(failed)?.status;
        ctx.recorder.event('ledger-failure-surfaced', {
          state: failed.state,
          hasIncompletePrefix,
          hasEisdirReason,
          editsOnFailure,
          failedGraphStatus,
          result: failed.result,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: healthy.state === 'done' && hasEisdirReason ? 2 : 1, hints: 0, calls: 2 });

        const failureCheck = same('ledger write failure was not surfaced with reason in parent result',
          [failed.state, hasIncompletePrefix, hasEisdirReason, editsOnFailure, failedGraphStatus],
          ['done', true, true, 1, 'failed']);

        return healthyCheck ?? failureCheck ?? { ok: true };
      } finally {
        setTestStateRoot(previousRoot ?? null);
      }
    },
  },
];
