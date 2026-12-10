// ELS-SUBAGENT-PROGRESS-STREAM-1 — Child output reaches panel scrollback before task completion.
import assert from 'node:assert/strict';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHILD-PROGRESS-LIVE',
    title: 'Child output reaches panel scrollback before task completion',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'child-progress-live');
      mkdirSync(dir, { recursive: true });
      const journalPath = join(dir, 'journal.json');
      const registry = new AgentRegistry();
      const core = createElsCore({
        load: () => loadJournal(journalPath),
        save: (journal) => saveJournal(journalPath, journal),
        spawn: () => { throw new Error('Child tabs must stay virtual'); },
      });
      const tabs = createChildTabs({ core });

      let onProgress!: () => void;
      const progressDelivered = new Promise<void>((resolve) => { onProgress = resolve; });
      let releaseTool!: () => void;
      const toolBarrier = new Promise<void>((resolve) => { releaseTool = resolve; });

      const wired = wireElsChildProducer({
        registry,
        ws: 'SIM',
        cwd: ctx.universeRoot,
        socketPath: join(dir, 'els.sock'),
        request: async (_path, req: ElsRequest) => {
          if (req.op !== 'child') throw new Error(`Unexpected op ${req.op}`);
          const res = dispatchChild(tabs, req);
          if (req.action === 'progress') onProgress();
          return res;
        },
      });

      try {
        let turn = 0;
        const provider: LLMProvider = {
          name: 'fake',
          defaultModel: 'fake',
          available: () => true,
          async *chat() {},
          async *streamChat() {
            if (++turn === 1) {
              yield { type: 'tool_call', id: 'call-1', name: 'Read', args: { path: 'spec.md' } };
            } else {
              yield { type: 'text', delta: 'DONE' };
            }
          },
        };
        const spawned = registry.spawn({
          definition: { name: 'child-live', systemPrompt: 'Read spec', tools: ['Read'] },
          prompt: 'Read spec.md',
          background: true,
          provider,
          tools: [{ name: 'Read', description: 'Read file', parameters: { type: 'object', properties: {} } }],
          dispatchTool: async () => {
            await progressDelivered;
            await toolBarrier;
            return 'spec-body';
          },
        });
        const drain = (async () => { for await (const _ of spawned.events) { /* drain */ } })();

        await progressDelivered;
        assert.equal(spawned.task.state, 'running');
        const livePane = loadJournal(journalPath).panes.find((pane) => pane.kind === 'harness-child');
        assert.equal(livePane?.state, 'working');
        assert.equal(livePane?.scrollback, 'Read {"path":"spec.md"}');
        ctx.recorder.event('child-progress.live', { taskState: spawned.task.state, scrollback: livePane?.scrollback });

        releaseTool();
        await drain;
        assert.equal(spawned.task.state, 'done');
        return { ok: true };
      } finally {
        wired.dispose();
        core.stopAll();
      }
    },
  },
];
