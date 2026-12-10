import { expect, test } from 'bun:test';
import { simWorldScenarios } from './child-harness-batch-remote-spawn.js';
import type { SimWorldScenarioContext } from '../types.js';

test('selected SSH host receives the harness envelope and acknowledges completion and stop, and minih batch retry records zero child-start failures', async () => {
  const receipts: unknown[] = [];
  const scene = simWorldScenarios[0]!;
  const ctx = {
    recorder: {
      event(name: string, data: unknown) {
        if (name === 'fleet.batch-child-start') receipts.push(data);
      },
    },
  } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(receipts).toEqual([
    { attempt: 'initial', started: 0, failures: 4, startFailures: 4, states: ['failed', 'failed', 'failed', 'failed'], startedGoals: [] },
    { attempt: 'retry', started: 4, failures: 0, startFailures: 0, states: ['done', 'done', 'done', 'done'], startedGoals: ['retry-1', 'retry-2', 'retry-3', 'retry-4'] },
    { attempt: 'child-failed-after-start', started: 4, failures: 1, startFailures: 0, states: ['failed', 'done', 'done', 'done'], startedGoals: ['retry-1', 'retry-2', 'retry-3', 'retry-4'] },
  ]);
});
