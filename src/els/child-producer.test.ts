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
  await Bun.sleep(0);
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

function fakeProgressRegistry() {
  type Registry = Parameters<typeof wireElsChildProducer>[0]['registry'];
  type Listener<Key extends keyof Registry> = Parameters<Registry[Key]>[0];
  const task = new AgentRegistry().register({ name: 'probe', systemPrompt: '' }, 'probe', { id: 'child-1' });
  let start!: Listener<'onTaskStart'>;
  let progress!: Listener<'onTaskProgress'>;
  let done!: Listener<'onTaskDone'>;
  const requests: ElsRequest[] = [];
  const dispose = { dispose() {} };
  const wired = wireElsChildProducer({
    registry: {
      onTaskStart: (listener) => { start = listener; return dispose; },
      onTaskProgress: (listener) => { progress = listener; return dispose; },
      onTaskDone: (listener) => { done = listener; return dispose; },
    },
    ws: 'SIM',
    socketPath: '/unused.sock',
    request: async (_path, request) => {
      requests.push(request);
      return { exitCode: 0, message: 'ok' };
    },
  });
  return {
    requests,
    start: () => start(task),
    tool: (name: string, args: Record<string, unknown> = {}) =>
      progress(task.id, { type: 'tool_call', id: 'call', name, args }),
    done: async () => {
      task.state = 'done';
      task.result = 'ok';
      done(task);
      await Bun.sleep(0);
      wired.dispose();
    },
  };
}

test('start, Read/Bash/Edit, done emit one start, the latest progress line, and one end in order', async () => {
  const fake = fakeProgressRegistry();
  fake.start();
  fake.tool('Read');
  fake.tool('Bash');
  fake.tool('Edit', { path: 'notes.md' });
  await fake.done();
  expect(fake.requests).toEqual([
    { op: 'child', action: 'start', id: 'child-1', ws: 'SIM', source: 'subagent', label: 'probe' },
    { op: 'child', action: 'progress', id: 'child-1', line: 'Edit {"path":"notes.md"}' },
    { op: 'child', action: 'end', id: 'child-1', ok: true, summary: 'ok' },
  ]);
});

test('50 tool calls in a single tick emit at most two progress lines', async () => {
  const fake = fakeProgressRegistry();
  fake.start();
  for (let index = 0; index < 50; index++) fake.tool('Read', { index });
  await fake.done();
  const lines = fake.requests.filter((r) => r.op === 'child' && r.action === 'progress');
  expect(lines).toEqual([{ op: 'child', action: 'progress', id: 'child-1', line: 'Read {"index":49}' }]);
});

test('token-shaped tool arguments are redacted before progress leaves the producer', async () => {
  const fake = fakeProgressRegistry();
  fake.start();
  fake.tool('Bash', { command: 'echo ghp_01234567890123456789' });
  await fake.done();
  expect(fake.requests).toContainEqual({ op: 'child', action: 'progress', id: 'child-1', line: 'Bash {"command":"echo ghp_***"}' });
  expect(JSON.stringify(fake.requests)).not.toContain('01234567890123456789');
});
