import { expect, test } from 'bun:test';
import { createCapsulePolicy } from '../../../core-turn/capsule-policy.js';
import { simWorldScenarios } from './small-goal-timeout.js';
import type { SimWorldScenarioContext } from '../types.js';

test('scene checks literal minute and proportional timeout caps', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(5);
});

test('existing capsule decisions retain sync and detach behavior', () => {
  const input = { tool: 'Bash', kind: 'shell' } as const;
  const policy = createCapsulePolicy({ turnConfig: () => ({ syncCapMs: 27 }), log: () => {} });
  expect(policy.decide(input)).toEqual({ mode: 'sync', syncCapMs: 27, reason: 'capsule-sync-cap' });
  expect(policy.decide({ ...input, requestedBackground: true })).toEqual({ mode: 'detach', syncCapMs: 0, reason: 'requested-background' });
});

test('invalid goal budgets and sizes are rejected', () => {
  const policy = createCapsulePolicy({ turnConfig: () => ({}) });
  for (const args of [[0, 1, 4], [90, 0, 4], [90, 1, 0], [Infinity, 1, 4], [90, NaN, 4]] as const) {
    expect(() => policy.goalTimeoutCapMs({ goalTimeoutMin: args[0] }, args[1], args[2])).toThrow(RangeError);
  }
});
