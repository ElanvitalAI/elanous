// ACP-PARITY-RESUME-RESET — the shared reset reader. Expected values are literals (rule 11).
import { expect, test } from 'bun:test';
import { activeQuotaWindowStart, isQuotaWording, parseResetAt } from './quota-reset.js';
import { classifyHandFailure } from '../acp/acp-hand-event-adapter.js';
import { turnReplyFailureMessage, savedFailureCause } from '../tui/core/next-public-reply.js';
import { nextTuiErrorCard } from '../tui/chat/error-card.js';

const NOW = new Date('2026-12-03T06:00:00Z');

test('parseResetAt: ISO · retry in N s · try again in h+m · resets in 2h30m · wall clock without date is not guessed', () => {
  expect(parseResetAt('Claude has reached its subscription limit until 2026-12-03T09:00:00.000Z. Another model will be used until then.', NOW)).toBe('2026-12-03T09:00:00.000Z');
  expect(parseResetAt('429 Too Many Requests: retry after 30s', NOW)).toBe('2026-12-03T06:00:30.000Z');
  expect(parseResetAt("You've hit your usage limit. Try again in 2 hours 5 minutes.", NOW)).toBe('2026-12-03T08:05:00.000Z');
  expect(parseResetAt('usage limit · resets in 2h30m', NOW)).toBe('2026-12-03T08:30:00.000Z');
  expect(parseResetAt('5-hour limit reached ∙ resets 3pm', NOW)).toBeUndefined();
  expect(parseResetAt('quota exceeded', NOW)).toBeUndefined();
});

test('isQuotaWording: subscription / usage / rate wording yes · auth no', () => {
  expect(['has reached its subscription limit', 'RESOURCE_EXHAUSTED', 'rate limit', '5-hour limit reached', '401 Unauthorized'].map(isQuotaWording)).toEqual([true, true, true, true, false]);
});

test('the ACP classifier still carries the reset (shared reader)', () => {
  expect(classifyHandFailure(new Error('RESOURCE_EXHAUSTED: quota; retry in 60 seconds'), () => NOW)).toEqual({ class: 'usage_limit', message: 'RESOURCE_EXHAUSTED: quota; retry in 60 seconds', resetAt: '2026-12-03T06:01:00.000Z' });
});

test('the Next TUI failure line shows when the window opens again (the hand screen the tab-health ladder reads) · only the instant crosses', () => {
  const acp = 'Claude has reached its subscription limit until 2026-12-03T09:00:00.000Z. Another model will be used until then.';
  const line = turnReplyFailureMessage('t1', true, undefined, acp);
  expect(line).toBe('요청을 처리하지 못했습니다. (Rate limit exceeded or provider overloaded) · resets 2026-12-03T09:00:00.000Z');
  expect(nextTuiErrorCard(line!)[0]).toBe('✘ Could not process the request. (Rate limit exceeded or provider overloaded) · resets 2026-12-03T09:00:00.000Z');
  expect(savedFailureCause(line!)).toBe('Rate limit exceeded or provider overloaded');
  expect(turnReplyFailureMessage('t1', true, undefined, 'upstream returned 503 Service Unavailable, retry in 5s')).toBe('요청을 처리하지 못했습니다. (Provider server error)');
  expect(turnReplyFailureMessage('t1', true, undefined, 'HTTP 429 rate limit exceeded for key sk-SECRET123456')).toBe('요청을 처리하지 못했습니다. (Rate limit exceeded or provider overloaded)');
});

test('the weekly window starts at the inclusive reset instant and ends before the next reset', () => {
  const start = NOW.toISOString();
  const end = '2026-12-10T06:00:00.000Z';
  expect(activeQuotaWindowStart(start, end, NOW.getTime())).toBe(NOW.getTime());
  expect(activeQuotaWindowStart(start, end, NOW.getTime() - 1)).toBeUndefined();
  expect(activeQuotaWindowStart(start, end, Date.parse(end))).toBeUndefined();
  expect(activeQuotaWindowStart('invalid', end, NOW.getTime())).toBeUndefined();
  expect(activeQuotaWindowStart(start, null, NOW.getTime())).toBeUndefined();
});
