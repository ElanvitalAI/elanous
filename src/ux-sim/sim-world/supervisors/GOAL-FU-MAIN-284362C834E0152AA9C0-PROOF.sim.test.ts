import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-FU-MAIN-284362C834E0152AA9C0-PROOF.js';

test('the recovery scene runs the current test and reproduces the historical assertion', async () => {
  const events: string[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (name: string) => events.push(name) } } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['recovery.test-green', 'recovery.historical-test-red']);
}, 120_000);
