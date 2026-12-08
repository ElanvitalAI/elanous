import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { wireElsChildProducer } from '../../../els/child-producer.js';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { loadJournal, saveJournal } from '../../../els/journal.js';
import { dispatchChild, type ElsRequest } from '../../../els/server.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

async function observe<T>(read: () => T | undefined, label: string): Promise<T> {
  const deadline = Date.now() + 4000;
  do {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(20);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-SUBAGENT-PROGRESS-STREAM',
  title: 'Subagent progress reaches ELS child tabs',
  async run(ctx) {
    const registry = new AgentRegistry();
    const journalDir = join(ctx.universeRoot, 'els-progress');
    mkdirSync(journalDir, { recursive: true });
    const journalPath = join(journalDir, 'journal.json');
    const core = createElsCore({
      load: () => loadJournal(journalPath),
      save: (journal) => saveJournal(journalPath, journal),
      spawn: () => { throw new Error('Child tabs must be virtual'); },
    });
    let tabs: ReturnType<typeof createChildTabs> | undefined;
    let unavailableRequests = 0;
    const ask = async (_path: string, request: ElsRequest) => {
      if (!tabs) {
        unavailableRequests++;
        throw new Error('ELS server unavailable');
      }
      if (request.op !== 'child') throw new Error(`Unexpected operation: ${request.op}`);
      return dispatchChild(tabs, request);
    };
    const socketPath = join(journalDir, 'els.sock');
    const wired = wireElsChildProducer({ registry, ws: 'SIM', cwd: ctx.universeRoot, socketPath, request: ask });
    const longLine = 'x'.repeat(4096);
    let toolCalls = 0;

    const spawn = (beforeToolResult: () => Promise<void>) => {
      let turns = 0;
      const provider: LLMProvider = {
        name: 'fake', defaultModel: 'fake', available: () => true,
        async *chat() {},
        async *streamChat() {
          if (++turns === 1) {
            yield { type: 'tool_call', id: 'read-1', name: 'Read', args: { path: 'notes.md' } };
          } else {
            yield { type: 'text', delta: `First line\n${longLine}` };
          }
        },
      };
      return registry.spawn({
        definition: { name: 'progress-probe', systemPrompt: 'Check progress.', tools: ['Read'] },
        prompt: 'Read the notes.',
        background: true,
        provider,
        tools: [{ name: 'Read', description: 'Read notes', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          toolCalls++;
          await beforeToolResult();
          return 'notes';
        },
      });
    };

    try {
      // The transport is offline. The provider and tool still complete normally.
      const offline = spawn(async () => {});
      for await (const _ of offline.events) { /* drain the real runner */ }
      if (offline.task.state !== 'done' || offline.task.result !== `First line\n${longLine}` || toolCalls !== 1 || unavailableRequests === 0) {
        throw new Error('The absent ELS server affected the agent');
      }
      ctx.recorder.event('els-progress.offline', { state: offline.task.state, toolCalls });

      tabs = createChildTabs({ core });
      const readTab = (): string =>
        loadJournal(journalPath).panes.find((pane) => pane.kind === 'harness-child')?.scrollback ?? '';
      let liveLine = '';
      const online = spawn(async () => {
        liveLine = await observe(() => {
          const text = readTab();
          return text === 'Read {"path":"notes.md"}' ? text : undefined;
        }, 'Read in the working child tab');
      });
      for await (const _ of online.events) { /* drain the real runner */ }
      if (online.task.state !== 'done' || !liveLine) throw new Error(online.task.error ?? 'No live scrollback');

      const clipped = 'x'.repeat(199) + '…';
      const ended = await observe(() => {
        const text = readTab();
        return text.split('\n')[2]?.includes('First line') ? text : undefined;
      }, 'completion in child scrollback');
      const lines = ended.split('\n');
      if (lines[0] !== 'Read {"path":"notes.md"}' || lines[1] !== clipped || lines.length !== 3) {
        throw new Error('Expected the live tool call followed by one clipped last output line and completion');
      }
      const late = await ask(socketPath, { op: 'child', action: 'progress', id: online.task.id, line: 'Late progress' });
      if (late.exitCode !== 1 || late.message !== `els child: ${online.task.id} already ended` || readTab() !== ended) {
        throw new Error('Late progress changed a finished child tab');
      }
      ctx.recorder.event('els-progress.scrollback', { liveLine, outputLength: lines[1].length, late: late.exitCode });
      return { ok: true };
    } finally {
      wired.dispose();
      core.stopAll();
    }
  },
}];
