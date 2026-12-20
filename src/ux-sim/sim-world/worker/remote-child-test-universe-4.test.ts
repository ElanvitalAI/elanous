import { expect, test } from 'bun:test';
import { simWorldScenarios } from './remote-child-test-universe-4.js';
import { simPolicy, universeWorld } from './remote-test-universe.js';
import { remoteChildHarnessCommand } from '../../../worker/subagent-overflow.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the overflow scene records nine independent child executions', async () => {
  const [scene] = simWorldScenarios;
  const events: Record<string, unknown>[] = [];
  const result = await scene!.run({
    recorder: {
      event(name: string, data: Record<string, unknown>) {
        expect(name).toBe('overflow-execution');
        events.push(data);
      },
    },
  } as SimWorldScenarioContext);
  expect(result).toEqual({ ok: true });
  expect(events.map(({ taskId }) => taskId)).toEqual([
    'test-empty', 'test-representative', 'test-large',
    'sim-empty', 'sim-representative', 'sim-large',
    'prod-empty', 'prod-representative', 'prod-large',
  ]);
  expect(events.map(({ launcher }) => launcher)).toEqual([
    true, true, true, true, true, true, false, false, false,
  ]);
}, 60_000);

test('SSH executes direct harness commands with shell quoting intact', async () => {
  const world = universeWorld(['worker']);
  try {
    const command = remoteChildHarnessCommand(['printf', '%s', '{goal}'], {
      taskId: 'direct', description: '', prompt: "worker's $HOME", subagentType: 'agent', depth: 0,
    });
    const result = await world.ssh('worker', command, null, { timeoutMs: simPolicy(world.github).meshProbeTimeoutS * 1000 });
    expect([result.code, result.stdout, world.transport]).toEqual([0, "worker's $HOME", ['direct']]);
  } finally {
    world.done();
  }
});
