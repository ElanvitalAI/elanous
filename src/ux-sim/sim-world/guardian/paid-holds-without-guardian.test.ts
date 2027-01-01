import { afterEach, expect, spyOn, test } from 'bun:test';
import * as accounts from '../../../kit/resource-facts/llm-accounts.js';
import * as decide from '../../../kit/resource-facts/llm-decide.js';
import { paidSpendStop, resetPaidStopMemo } from '../../../kit/resource-facts/paid-stop.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './paid-holds-without-guardian.js';

const PAID = 'https://openrouter.ai/api/v1/chat/completions', SUBSCRIPTION = 'https://chatgpt.com/backend-api/codex/responses';
afterEach(() => resetPaidStopMemo());

test('PAID-HOLDS-WITHOUT-GUARDIAN · the limits hold while the guardian stands still, and subscriptions go on', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});

test('a server that cannot reach HQ: one missed answer holds nothing, a longer silence begins no new paid run', () => {
  const at = Date.parse('2026-12-25T01:00:00Z'), read = { events: [], warning: 'HQ guardian state unavailable', hqStateUnavailable: true };
  const row = { provider: 'openrouter', credits: { value: true, winner: null } };
  const answer = (stateAt: string | null) => ({ accounts: [row], stateAt, stateStale: null }) as unknown as decide.LlmAccountDecision;
  const events = spyOn(decide, 'readLlmPolicyEvents').mockImplementation(() => read as never);
  const decision = spyOn(decide, 'llmAccountDecision').mockImplementation(() => answer(new Date(at).toISOString()));
  const policy = spyOn(accounts, 'loadLlmAccountPack').mockImplementation(() => ({ pack: { levels: { stateMaxAgeMin: 45 } } }) as never);
  const ask = (min: number, run: string, url = PAID) => paidSpendStop(url, () => ({ by: 'test', run }), new Date(at + min * 60_000)) === null;
  try {
    expect(ask(1, 'began')).toBe(true);
    decision.mockImplementation(() => answer(null));
    expect([ask(5, 'new'), ask(600, 'new'), ask(600, 'began'), ask(600, 'new', SUBSCRIPTION)]).toEqual([true, false, true, true]);
  } finally { events.mockRestore(); decision.mockRestore(); policy.mockRestore(); }
});
