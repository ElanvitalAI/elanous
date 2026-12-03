import { describe, expect, test } from 'bun:test';
import { decideTurnAutoRetry, TURN_AUTO_RETRY_DELAYS_MS, TURN_AUTO_RETRY_MAX_ATTEMPTS } from './turn-auto-retry.js';

describe('decideTurnAutoRetry (HAND-LLM-ERROR-AUTO-RESUME)', () => {
  test('a transient provider failure retries with the backoff ladder', () => {
    expect(decideTurnAutoRetry({ error: 'HTTP 503 service unavailable', attempt: 0 }))
      .toMatchObject({ retry: true, attempt: 1, delayMs: TURN_AUTO_RETRY_DELAYS_MS[0], cause: 'Provider server error' });
    expect(decideTurnAutoRetry({ error: 'fetch failed: ECONNRESET', attempt: 1 }))
      .toMatchObject({ retry: true, attempt: 2, delayMs: TURN_AUTO_RETRY_DELAYS_MS[1] });
    expect(decideTurnAutoRetry({ error: 'Error: 429 too many requests', attempt: 2 }))
      .toMatchObject({ retry: true, attempt: 3, delayMs: TURN_AUTO_RETRY_DELAYS_MS[2] });
  });

  test('the cap is 3 — the 4th failure keeps the failure card for run-doctor', () => {
    expect(decideTurnAutoRetry({ error: 'HTTP 502 bad gateway', attempt: TURN_AUTO_RETRY_MAX_ATTEMPTS }).retry).toBe(false);
    expect(TURN_AUTO_RETRY_MAX_ATTEMPTS).toBe(3);
  });

  test('never retries auth, a rejected tool schema, missing config, or an unclassified error', () => {
    expect(decideTurnAutoRetry({ error: 'HTTP 401 unauthorized' }).retry).toBe(false);
    expect(decideTurnAutoRetry({ error: 'HTTP 401 unauthorized', authFailureKind: 'codex-auth-failed' }).retry).toBe(false);
    expect(decideTurnAutoRetry({ error: 'a tool schema was rejected by the provider' }).retry).toBe(false);
    expect(decideTurnAutoRetry({ error: 'No config yet — run `elanous` once interactively before using the Next TUI REPL.' }).retry).toBe(false);
    expect(decideTurnAutoRetry({ error: 'something odd' }).retry).toBe(false);
    expect(decideTurnAutoRetry({ error: undefined }).retry).toBe(false);
    // authFailureKind wins even over transient wording
    expect(decideTurnAutoRetry({ error: 'HTTP 503 service unavailable', authFailureKind: 'llm-unset' }).retry).toBe(false);
  });

  test('timeout and stream-cut counts are transient; the cause label is secret-free', () => {
    expect(decideTurnAutoRetry({ error: 'request timed out after 120s (ETIMEDOUT)' }).cause).toBe('No response; timed out');
    expect(decideTurnAutoRetry({ error: 'stream ended unexpectedly' }).cause).toBe('Response stream was cut');
  });
});
