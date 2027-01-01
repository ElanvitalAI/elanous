import { test, expect } from 'bun:test';
import { readLlmPackRaw } from '../kit/resource-facts/llm-pack.js';
import { DEFAULT_ALLOC_POLICY, effectivePolicy } from './policy.js';

test('allocation and review share the account operating values', () => {
  const { raw, errors } = readLlmPackRaw();
  expect(errors).toEqual([]);
  const accounts = (raw!.accounts as any).providers;
  const review = (raw!.uses as any).uses.review;
  expect(DEFAULT_ALLOC_POLICY.providers.openrouter.dailyUsd).toBe(accounts.openrouter.accounts.default.daily_credit_budget);
  expect(DEFAULT_ALLOC_POLICY.paidDailyCapUsd).toBe(accounts.openrouter.accounts.default.daily_credit_budget);
  expect(DEFAULT_ALLOC_POLICY.providers.grok.windowCapPct).toBe(accounts.grok.weekly_cap_percent);
  expect(effectivePolicy([]).providers.openrouter.dailyUsd).toBe(accounts.openrouter.accounts.default.daily_credit_budget);
  expect(effectivePolicy([]).paidDailyCapUsd).toBe(accounts.openrouter.accounts.default.daily_credit_budget);
  expect(effectivePolicy([]).providers.grok.windowCapPct).toBe(accounts.grok.weekly_cap_percent);
  expect(accounts.grok.accounts.default.subscription_cap_percent).toBe(accounts.grok.weekly_cap_percent);
  // source: #58070 — review has its own stricter Grok cap.
  expect(review.blocked.grok.weekly_cap_percent).toBe(70);
});
