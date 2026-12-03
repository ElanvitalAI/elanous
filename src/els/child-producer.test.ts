import { expect, test } from 'bun:test';
import { AgentRegistry } from '../agent/registry.js';
import { wireElsChildProducer } from './child-producer.js';
import { createChildTabs } from './child-tabs.js';
import { dispatchChild, type ElsRequest } from './server.js';

test('sub-agent start and end become child start/end requests; a failing server is ignored', async () => {
  const registry = new AgentRegistry();
  const sent: ElsRequest[] = [];
  const wired = wireElsChildProducer({ registry, ws: 'OP', socketPath: '/x/els.sock',
    request: (_path, request) => { sent.push(request); return Promise.reject(new Error('no server')); } });
  const def = { name: 'general-purpose', description: 'd' } as never;
  const task = registry.register(def, 'prompt');
  await registry.runManaged(task.id, async () => 'all good');
  expect(sent.map((r) => (r.op === 'child' ? [r.action, r.ws ?? '', r.source ?? ''] : []))).toEqual([['start', 'OP', 'subagent'], ['end', '', '']]);
  const end = sent[1]!;
  expect(end.op === 'child' && end.ok === true && end.summary).toBe('all good');
  wired.dispose();
  const again = registry.register(def, 'p2');
  await registry.runManaged(again.id, async () => 'x');
  expect(sent).toHaveLength(2);
});

test('background sub-agent sets immediateTab so childTabs opens virtual child tab at once', async () => {
  const registry = new AgentRegistry();
  const opened: string[] = [];
  const tabs = createChildTabs({
    tabAfterMs: 60_000,
    closeDelayMs: 60_000,
    core: {
      openVirtual: (input) => { opened.push(input.title); return { exitCode: 0, message: JSON.stringify({ pane: 'vp_1' }) }; },
      patchVirtual: () => ({ exitCode: 0, message: 'ok' }),
      closeVirtual: () => ({ exitCode: 0, message: 'ok' }),
    },
  });
  const wired = wireElsChildProducer({
    registry,
    ws: 'OP',
    socketPath: '/x/els.sock',
    request: async (_path, req) => req.op === 'child' ? dispatchChild(tabs, req) : { exitCode: 2, message: 'no' },
  });
  let release!: () => void;
  const def = { name: 'bg-probe', description: 'd' } as never;
  const { task, events } = registry.spawn({
    definition: def,
    prompt: 'bg task',
    background: true,
    dispatchTool: async () => ({}),
    provider: {
      name: 'fake',
      defaultModel: 'fake',
      available: () => true,
      async *streamChat() {
        await new Promise<void>((r) => { release = r; });
        yield { type: 'text', delta: 'BG_DONE' };
      },
      async *chat() { yield 'BG_DONE'; },
    } as never,
  });
  const drain = (async () => { for await (const _ of events) { /* drain */ } })();
  await new Promise((r) => setTimeout(r, 30));
  expect(opened.length).toBe(1);
  expect(opened[0]).toContain('bg-probe');
  expect(tabs.tree('OP').some((row) => row.id === task.id && row.state === 'working')).toBe(true);
  release();
  await drain;
  wired.dispose();
});
