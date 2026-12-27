import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-FU-MAIN-7819F60B0337ECAD3079-PROOF.js';

test('the recovery scene runs the current test and reproduces the historical assertion', async () => {
  const events: string[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (name: string) => events.push(name) } } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['recovery.test-green', 'recovery.historical-test-red']);
}, 120_000);
