// Done-when: Elanous tool and progress pane messages are in events.jsonl while
// the native agent turn is active. Its reply follows the last tool event.
import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copilotEventsPath, readCopilotEvents } from '../../../copilot/events.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import { liveCopilotPorts } from '../../../copilot/live.js';
import type { SimWorldScenario } from '../types.js';

export async function verifyElanousLiveProgress(root: string) {
  const state = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  const ack = join(root, 'progress-seen');
  const child = join(root, 'agent.ts');
  const runId = 'elanous-live-progress';
  // Synthetic turn callbacks go through the real agent JSON writer, child
  // stdout reader, Copilot graph and ledger.
  writeFileSync(child, `
    import { existsSync, writeFileSync } from 'node:fs';
    if (process.argv.slice(2).join(' ') === 'usage --json') {
      console.log('{}');
      process.exit(0);
    }
    if (process.argv.slice(2, 5).join(' ') !== 'agent --json --stream-events') process.exit(9);
    process.env.ELANOUS_STATE_DIR = ${JSON.stringify(state)};
    const { runChatTurnCli } = await import(${JSON.stringify(new URL('../../../cli/agent-cli.ts', import.meta.url).href)});
    await runChatTurnCli({
      cfg: { llm: { provider: 'auto', model: '' }, chat: { toolDeny: [] } },
      userText: 'Write hello.txt', explicitSessionId: undefined, reuseActive: false,
      forceNew: true, json: true, streamEvents: true,
      runTurn: async ({ sessionId, onDelta, onToolCall, onToolResult }) => {
        onDelta('Writing hello.txt');
        onToolCall({ id: 'write', name: 'Write', args: {} });
        const ack = ${JSON.stringify(ack)};
        const deadline = Date.now() + 3000;
        while (!existsSync(ack) && Date.now() < deadline) await Bun.sleep(10);
        if (!existsSync(ack)) throw new Error('Pane progress was not persisted during the turn');
        writeFileSync('hello.txt', 'hello\\n');
        onToolResult({ id: 'write', name: 'Write', result: {} });
        onDelta('Wrote hello.txt');
        return { text: 'Wrote hello.txt', provider: 'fixture', model: null,
          meta: { id: sessionId }, usedTokens: 0, droppedMessages: 0, memoryIds: [] };
      },
    });
  `);
  const load = loadCopilotPolicy();
  const policy = { ...load, assign: { ...load.assign, outcomesLedger: join(state, 'outcomes.jsonl') } };
  const ledger = copilotEventsPath(state, runId);
  const messages = () => readCopilotEvents(ledger).flatMap((e) =>
    e.type === 'pane-message' && e.direction === 'from' && e.body === 'elanous' ? [[e.kind, e.text]] : []);
  const ports = liveCopilotPorts({
    policy, stateRoot: state, eln: [process.execPath, child],
    pathEnv: '', // Elanous is available through the explicit CLI invocation above.
    llm: async (system) => system.startsWith('You turn a goal')
      ? JSON.stringify({ deliverable: 'hello.txt', doneWhen: [{ id: 'c1', kind: 'file', path: 'hello.txt', contains: 'hello' }], questions: [] })
      : JSON.stringify({ parts: [{ id: 'p1', kind: 'code', brief: 'Write hello.txt', checks: ['c1'] }] }),
  });
  const result = await runCopilotGoal({ goal: 'Write hello.txt.', workdir: work, mode: 'elanous', panes: ['elanous'] }, ports, {
    stateRoot: state, runId,
    onEvent: (e) => {
      if (e.type === 'pane-message' && e.direction === 'from' && e.body === 'elanous' && e.kind === 'tool'
          && JSON.stringify(messages()) === JSON.stringify([['progress', 'Writing hello.txt'], ['tool', 'Write start']])) {
        writeFileSync(ack, '');
      }
    },
  });
  const pane = messages();
  deepStrictEqual(pane, [['progress', 'Writing hello.txt'], ['tool', 'Write start'], ['tool', 'Write end'], ['reply', 'Wrote hello.txt']]);
  equal(result.terminal, 'done');
  return pane;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-ELANOUS-LIVE-PROGRESS',
  title: 'Elanous publishes pane progress and tool events before its reply',
  async run(ctx) {
    try {
      const pane = await verifyElanousLiveProgress(ctx.universeRoot);
      ctx.recorder.event('copilot.pane-message-order', { pane });
      return { ok: true };
    } catch (error) {
      const reason = String(error);
      return { ok: false, reason, diff: reason };
    }
  },
}];
