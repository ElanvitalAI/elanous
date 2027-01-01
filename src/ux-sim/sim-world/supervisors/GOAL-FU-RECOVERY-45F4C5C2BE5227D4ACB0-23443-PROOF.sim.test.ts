import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-45F4C5C2BE5227D4ACB0-23443-PROOF.js';

test('legacy board recovery proof passes through group chat', async () => {
  const events: unknown[] = [];
  const scenario = simWorldScenarios[0]!;
  const outcome = await scenario.run({
    universeRoot: process.cwd(),
    recorder: { event(_name: string, payload: unknown) { events.push(payload); } },
  } as unknown as Parameters<typeof scenario.run>[0]);
  expect(outcome).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect((events[0] as { checks: { pass: boolean }[] }).checks.every((check) => check.pass)).toBe(true);
});
