import { describe, expect, test } from 'bun:test';
import { resolveModelContextWindow } from '../../models/context-window.js';
import { parseNextTuiModelCommand } from '../slash/model.js';
import { runLocalProviderCommand } from '../../tui-client/local-provider-command.js';
import { clearSessionProvider, getSessionProvider } from '../../tui-client/session-provider.js';

describe('subscription model context', () => {
  test('model choice routes through provider and retains the session selection', async () => {
    const session = 'land-repair-42190-context-test';
    try {
      const selected = parseNextTuiModelCommand('/model claude:claude-opus-5-5');
      expect(selected).toMatchObject({ kind: 'provider', providerCommand: 'use auto claude:claude-opus-5-5',
        model: { runtime: 'acp:claude', selection: { provider: 'auto', model: 'claude:claude-opus-5-5' } } });
      if (selected.kind !== 'provider') throw new Error('Expected provider command');
      await runLocalProviderCommand(selected.providerCommand, new AbortController().signal, () => {}, session);
      expect(getSessionProvider(session)).toEqual({ provider: 'auto', model: 'claude:claude-opus-5-5' });
      expect(resolveModelContextWindow(getSessionProvider(session)?.model)).toBe(1_000_000);
      const switched = parseNextTuiModelCommand('/provider use auto agy:claude-opus-5-5');
      expect(switched).toEqual({ kind: 'provider', providerCommand: 'use auto agy:claude-opus-5-5' });
      if (switched.kind !== 'provider') throw new Error('Expected provider command');
      await runLocalProviderCommand(switched.providerCommand, new AbortController().signal, () => {}, session);
      expect(getSessionProvider(session)).toEqual({ provider: 'auto', model: 'agy:claude-opus-5-5' });
      expect(resolveModelContextWindow(getSessionProvider(session)?.model)).toBe(1_000_000);
    } finally {
      clearSessionProvider(session);
    }
  });

  test('subscription prefixes size the underlying vendor model', () => {
    expect(resolveModelContextWindow('claude:claude-opus-5-5')).toBe(1_000_000);
    expect(resolveModelContextWindow('agy:gemini-4-neon-high')).toBe(1_000_000);
  });

  test('native and unknown models retain their context behavior', () => {
    expect(resolveModelContextWindow('claude-opus-5-5')).toBe(1_000_000);
    expect(resolveModelContextWindow('gemini-4-neon-high')).toBe(1_000_000);
    expect(resolveModelContextWindow('local-unknown-model')).toBeNull();
  });
});
