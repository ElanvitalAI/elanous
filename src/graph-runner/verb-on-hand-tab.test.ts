import { expect, test } from 'bun:test';
import { defaultProductionInProcessHandlers, requireInProcessHandler } from './in-process-registry.js';
import { createVerbOnHandTabHandler, verbOnHandTabPortsForTest } from './verb-on-hand-tab.js';

test('a dead hand tab returns its pane and fails without replaying the verb', async () => {
  const commands: Array<readonly string[]> = [];
  const handler = createVerbOnHandTabHandler({
    async open(input) { commands.push(input.command); return { pane: 'p1', delivered: true }; },
    async status(pane) {
      return { pane, state: 'exited', reason: 'Process ended', inputEmpty: 'unknown', lastOutputAgoSec: 0, tool: null };
    },
    async readRun() { return undefined; },
    now: () => 0,
    async wait() { throw new Error('An exited tab must not wait'); },
  });
  const result = await handler({
    graphId: 'test', runId: 'parent', nodeId: 'hand',
    input: { verb: 'research', workspace: 'test', runtime: 'codex', ask: 'Read the local notes', context: { workdir: '/tmp' }, prior: {} },
    outputs: {},
  });
  expect(result).toMatchObject({ ok: false, outcome: 'failed', evidence: { pane: 'p1', reason: 'tab-exited' } });
  expect(commands).toHaveLength(1);
  expect(commands[0]?.some(arg => arg.endsWith('/research.yaml'))).toBe(true);
});

// HETERO-M1-VERB-ON-HAND-TAB-4-2: the graph node resolves handler:verb-on-hand-tab
// from the production registry and that function is what runs. Pane ports are
// stubbed so the call never opens a live tab.
test('a hand node dispatches through the production execution-unit registry', async () => {
  const registry = defaultProductionInProcessHandlers();
  const production = requireInProcessHandler('handler:verb-on-hand-tab', 'hand', registry);
  expect(production).toBe(registry['verb-on-hand-tab']);
  const commands: Array<readonly string[]> = [];
  verbOnHandTabPortsForTest.current = {
    async open(input) { commands.push(input.command); return { pane: 'production-hand', delivered: true }; },
    async status(pane) {
      return { pane, state: 'exited', reason: 'Process ended', inputEmpty: 'unknown', lastOutputAgoSec: 0, tool: null };
    },
    async readRun() { return undefined; },
    now: () => 0,
    async wait() { throw new Error('An exited tab must not wait'); },
  };
  try {
    const result = await production!({
      graphId: 'verb-on-hand-tab',
      runId: 'parent',
      nodeId: 'hand',
      input: { verb: 'research', workspace: 'test', runtime: 'codex', ask: 'Read the local notes', context: { workdir: '/tmp' }, prior: {} },
      outputs: {},
    });
    expect(result).toMatchObject({ ok: false, outcome: 'failed', evidence: { pane: 'production-hand', reason: 'tab-exited' } });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.some(arg => arg.endsWith('/research.yaml'))).toBe(true);
  } finally {
    verbOnHandTabPortsForTest.current = undefined;
  }
});
