import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatAutoCompactPolicyPath, loadChatAutoCompactPolicy, parseChatAutoCompactPolicy } from './chat-auto-compact-policy.js';
import { CHAT_DEFAULTS, parseChatConfig } from './chat.js';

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

  test('uses policy values and module-local booleans even when legacy config includes retired overrides', () => {
    const policy = { preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 };
    const effective = { enabled: true, partial: true, workingBudgetTokens: 256_000, ...policy };
    expect(CHAT_DEFAULTS.autoCompact).toEqual(effective);
    expect(parseChatConfig({}).autoCompact).toEqual(effective);
    expect(parseChatConfig(null).autoCompact).toEqual(effective);
    const legacy = parseChatConfig({
      autoCompact: { enabled: false, partial: false, preserveFirstN: 3, preserveLastN: 7, triggerRatio: 0.7 },
    }).autoCompact;
    expect(legacy).toEqual(effective);
    const activeBudget = parseChatConfig({
      autoCompact: { enabled: false, partial: false, workingBudgetTokens: 384_000, summarizerModel: 'synth-model' },
    }).autoCompact;
    expect(activeBudget).toEqual({ ...effective, workingBudgetTokens: 384_000, summarizerModel: 'synth-model' });
  });

  test('removes retired auto-compact config reader dependency from chat config', () => {
    const chatSource = readFileSync(join(import.meta.dir, 'chat.ts'), 'utf8');
    expect(chatSource).toContain('loadChatAutoCompactPolicy');
    expect(chatSource).not.toContain('loadAutoCompactPolicy');
    expect(chatSource).not.toContain("'./auto-compact-policy.js'");
  });

  test('rejects empty, oversized, malformed, and unsupported policies', () => {
    const oversizedKeys = Array.from({ length: 120 }, (_, i) => `extra_${i}: ${i}`).join('\n');
    for (const invalid of [
      '',
      '   \n\t',
      '{}',
      valid.replace('version: 1', 'version: 2'),
      valid.replace('preserveFirstN: 1\n', ''),
      valid + 'extra: 1\n',
      valid + oversizedKeys + '\n',
      valid.replace('triggerRatio: 0.85', 'triggerRatio: "0.85"'),
      valid.replace('preserveLastN: 4', 'preserveLastN: .inf'),
      valid.replace('preserveFirstN: 1', 'preserveFirstN: -1'),
      valid.replace('preserveFirstN: 1', 'preserveFirstN: 9999999'),
      valid.replace('preserveLastN: 4', 'preserveLastN: 101'),
      valid.replace('triggerRatio: 0.85', 'triggerRatio: 0.49'),
      valid.replace('triggerRatio: 0.85', 'triggerRatio: 1'),
      valid + 'version: 1\n',
      'version: [',
    ]) expect(() => parseChatAutoCompactPolicy(invalid)).toThrow();
    expect(parseChatAutoCompactPolicy('version: 1\npreserveFirstN: 100\npreserveLastN: 100\ntriggerRatio: 0.99\n')).toEqual({
      preserveFirstN: 100,
      preserveLastN: 100,
      triggerRatio: 0.99,
    });
  });

  test('does not hide missing files', () => {
    expect(() => loadChatAutoCompactPolicy('/nonexistent/chat-auto-compact.yaml')).toThrow();
  });
});
