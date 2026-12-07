import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { chatAutoCompactPolicyPath, loadChatAutoCompactPolicy, parseChatAutoCompactPolicy } from './chat-auto-compact-policy.js';
import { parseChatConfig } from './chat.js';

const valid = 'version: 1\npreserveFirstN: 1\npreserveLastN: 4\ntriggerRatio: 0.85\n';

describe('chat auto-compact policy', () => {
  test('loads version 1 autoCompact policy with the exact audited numeric defaults', () => {
    expect(loadChatAutoCompactPolicy()).toEqual({ preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 });
  });

  test('default loader reads the actual policy file rather than hardcoded defaults', () => {
    const path = chatAutoCompactPolicyPath();
    const original = readFileSync(path, 'utf8');
    try {
      writeFileSync(path, 'version: 1\npreserveFirstN: 2\npreserveLastN: 6\ntriggerRatio: 0.75\n');
      expect(loadChatAutoCompactPolicy()).toEqual({ preserveFirstN: 2, preserveLastN: 6, triggerRatio: 0.75 });
    } finally {
      writeFileSync(path, original);
    }
  });

  test('rejects fractional message counts', () => {
    expect(() => parseChatAutoCompactPolicy(valid.replace('preserveFirstN: 1', 'preserveFirstN: 1.5'))).toThrow('preserveFirstN must be an integer');
    expect(() => parseChatAutoCompactPolicy(valid.replace('preserveLastN: 4', 'preserveLastN: 4.5'))).toThrow('preserveLastN must be an integer');
  });

  test('preserves the existing config defaults and explicit preferences', () => {
    const policy = loadChatAutoCompactPolicy();
    const defaults = parseChatConfig({}).autoCompact;
    expect({ preserveFirstN: defaults.preserveFirstN, preserveLastN: defaults.preserveLastN, triggerRatio: defaults.triggerRatio }).toEqual(policy);
    const preferences = parseChatConfig({ autoCompact: { preserveFirstN: 3, preserveLastN: 7, triggerRatio: 0.7 } }).autoCompact;
    expect({ preserveFirstN: preferences.preserveFirstN, preserveLastN: preferences.preserveLastN, triggerRatio: preferences.triggerRatio }).toEqual({ preserveFirstN: 3, preserveLastN: 7, triggerRatio: 0.7 });
  });

  test('rejects malformed and unsupported policies', () => {
    for (const invalid of [
      valid.replace('version: 1', 'version: 2'),
      valid.replace('preserveFirstN: 1\n', ''),
      valid + 'extra: 1\n',
      valid.replace('triggerRatio: 0.85', 'triggerRatio: "0.85"'),
      valid.replace('preserveLastN: 4', 'preserveLastN: .inf'),
      valid.replace('preserveFirstN: 1', 'preserveFirstN: -1'),
      valid.replace('preserveLastN: 4', 'preserveLastN: 101'),
      valid.replace('triggerRatio: 0.85', 'triggerRatio: 0.49'),
      valid.replace('triggerRatio: 0.85', 'triggerRatio: 1'),
      valid + 'version: 1\n',
      'version: [',
    ]) expect(() => parseChatAutoCompactPolicy(invalid)).toThrow();
  });

  test('does not hide missing files', () => {
    expect(() => loadChatAutoCompactPolicy('/nonexistent/chat-auto-compact.yaml')).toThrow();
  });
});
