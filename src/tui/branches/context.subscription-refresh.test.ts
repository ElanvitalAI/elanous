import { describe, expect, test } from 'bun:test';
import { resolveModelContextWindow } from '../../models/context-window.js';
import { clearSessionProvider, getSessionProvider, parseSessionProvider, setSessionProvider } from '../../tui-client/session-provider.js';

describe('subscription model context windows', () => {
  test('resolves the selected vendor model rather than the subscription prefix', () => {
    expect(resolveModelContextWindow('claude:claude-opus-5-5')).toBe(1_000_000);
    expect(resolveModelContextWindow('agy:gemini-4-neon-high')).toBe(1_000_000);
  });

  test('keeps the subscription model in the session provider selection', () => {
    const session = 'subscription-refresh-test';
    try {
      setSessionProvider(session, parseSessionProvider('auto', 'agy:gemini-4-neon-high'));
      expect(getSessionProvider(session)).toEqual({ provider: 'auto', model: 'agy:gemini-4-neon-high' });
      expect(resolveModelContextWindow(getSessionProvider(session)?.model)).toBe(1_000_000);
    } finally {
      clearSessionProvider(session);
    }
  });

  test('preserves non-subscription and unknown model behavior', () => {
    expect(resolveModelContextWindow('claude:sonnet')).toBe(200_000);
    expect(resolveModelContextWindow('gpt-4o')).toBe(128_000);
    expect(resolveModelContextWindow('unknown-local-model')).toBeNull();
    expect(resolveModelContextWindow(undefined)).toBeNull();
  });
});
