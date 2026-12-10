// ELS-SUBAGENT-PROGRESS-STREAM-1: regression coverage for code-edit event bus and live child-progress panel scrollback.
// Note from origin/main check: `src/code-edit/events.ts` owns code-edit `EditResult`/`SourceDeltaEvent` pub/sub,
// while live child-progress forwarding is owned by `src/els/child-producer.ts` + `src/agent/registry.ts` (#43928).
// Both are verified here so a running subagent's child events reach nonempty panel scrollback before task completion.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRegistry } from '../agent/registry.js';
import { wireElsChildProducer } from '../els/child-producer.js';
import { createChildTabs } from '../els/child-tabs.js';
import { createElsCore } from '../els/core.js';
import { loadJournal, saveJournal } from '../els/journal.js';
import { dispatchChild, type ElsRequest } from '../els/server.js';
import type { LLMProvider } from '../llm.js';
import type { EditResult } from './types.js';
import {
  _clearEditResultListenersForTesting,
  publishEditResult,
  subscribeEditResult,
  subscribeSourceDelta,
} from './events.js';

function sampleEditResult(filePath: string): EditResult {
  const deltaLines = ['-a', '+b'];
  const changedCount = deltaLines.length / 2;
  return {
    ok: true,
    file_path: filePath,
    structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: deltaLines }],
    originalContent: 'a\n',
    newContent: 'b\n',
    edits: [{ old_string: 'a', new_string: 'b' }],
    linesAdded: changedCount,
    linesRemoved: changedCount,
  };
}

describe('src/code-edit/events pub/sub', () => {
  test('publishes edit results and source deltas to subscribers until unsubscribed', () => {
    _clearEditResultListenersForTesting();
    const seenEdits: string[] = [];
    const seenDeltas: string[] = [];
    const unsubEdit = subscribeEditResult((r) => seenEdits.push(r.file_path));
    const unsubDelta = subscribeSourceDelta((d) => seenDeltas.push(d.file.filePath));

    publishEditResult(sampleEditResult('src/example.ts'));
    expect(seenEdits).toEqual(['src/example.ts']);
    expect(seenDeltas).toEqual(['src/example.ts']);

    unsubEdit();
    unsubDelta();
    publishEditResult(sampleEditResult('src/second.ts'));
    expect(seenEdits).toEqual(['src/example.ts']);
    expect(seenDeltas).toEqual(['src/example.ts']);
    _clearEditResultListenersForTesting();
  });
});

describe('live subagent child-progress panel scrollback', () => {
  test('delivers nonempty panel scrollback while the child task is still running', async () => {
    const root = join(tmpdir(), `child-progress-live-${process.pid}-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const journalPath = join(root, 'journal.json');
    const registry = new AgentRegistry();
    const core = createElsCore({
      load: () => loadJournal(journalPath),
      save: (journal) => saveJournal(journalPath, journal),
      spawn: () => { throw new Error('Child tabs must stay virtual'); },
    });
    const tabs = createChildTabs({ core });

    let progressDelivered!: () => void;
    const progressGate = new Promise<void>((resolve) => { progressDelivered = resolve; });
    let releaseTool!: () => void;
    const toolBarrier = new Promise<void>((resolve) => { releaseTool = resolve; });

    const wired = wireElsChildProducer({
      registry,
      ws: 'OP',
      cwd: root,
      socketPath: join(root, 'els.sock'),
      request: async (_path, req: ElsRequest) => {
        if (req.op !== 'child') throw new Error(`Unexpected op ${req.op}`);
        const res = dispatchChild(tabs, req);
        if (req.action === 'progress') progressDelivered();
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
            yield { type: 'tool_call', id: 'tc-1', name: 'Read', args: { path: 'NOTES.md' } };
          } else {
            yield { type: 'text', delta: 'FINAL_LINE' };
          }
        },
      };
      const spawned = registry.spawn({
        definition: { name: 'progress-probe', systemPrompt: 'Check progress', tools: ['Read'] },
        prompt: 'Inspect NOTES.md',
        background: true,
        provider,
        tools: [{ name: 'Read', description: 'Read file', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          await progressGate;
          await toolBarrier;
          return 'ok';
        },
      });
      const drain = (async () => { for await (const _ of spawned.events) { /* drain */ } })();

      await progressGate;
      expect(spawned.task.state).toBe('running');
      const livePane = loadJournal(journalPath).panes.find((p) => p.kind === 'harness-child');
      expect(livePane?.state).toBe('working');
      expect(livePane?.scrollback).toBe('Read {"path":"NOTES.md"}');

      releaseTool();
      await drain;
      expect(spawned.task.state).toBe('done');
    } finally {
      wired.dispose();
      core.stopAll();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
