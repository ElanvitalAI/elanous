import { expect, test } from 'bun:test';
import { createVerbOnHandTabHandler } from './verb-on-hand-tab.js';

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
