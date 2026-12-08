import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserConfig } from '../user-config.js';
import { loadAutoCompactPolicy } from './auto-compact-policy.js';

const policy = `version: 1
auto_compact:
  enabled: false
  trigger_ratio: 0.91
  preserve_last_n: 7
  preserve_first_n: 0
  partial: false
  working_budget_tokens: 123456
`;

function withTempFile(text: string, check: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'eln-auto-compact-policy-'));
  try {
    const path = join(dir, 'fixture.json');
    writeFileSync(path, text);
    check(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('loads every default from an explicit auto-compact policy pack', () => {
  withTempFile(policy, (path) => {
    expect(loadAutoCompactPolicy(path)).toEqual({
      enabled: false,
      triggerRatio: 0.91,
      preserveLastN: 7,
      preserveFirstN: 0,
      partial: false,
      workingBudgetTokens: 123456,
    });
  });
});

test.each([
  ['trigger_ratio: 0.91', 'trigger_ratio: "0.91"', /auto_compact\.trigger_ratio/],
  ['trigger_ratio: 0.91', 'trigger_ratio: .inf', /auto_compact\.trigger_ratio/],
  ['enabled: false', 'enabled: "false"', /auto_compact\.enabled/],
  ['preserve_first_n: 0', 'preserve_first_n: 1.5', /auto_compact\.preserve_first_n/],
  ['working_budget_tokens: 123456', '', /auto_compact\.working_budget_tokens/],
  ['version: 1', 'version: 2', /version must be 1/],
] as const)('rejects a malformed pack when %s is replaced with %s', (field, replacement, error) => {
  withTempFile(policy.replace(field, replacement), (path) => {
    expect(() => loadAutoCompactPolicy(path)).toThrow(error);
  });
});

test('uses the shipped policy and honors the active working budget override', () => {
  const defaults = {
    enabled: true,
    triggerRatio: 0.85,
    preserveLastN: 4,
    preserveFirstN: 1,
    partial: true,
    workingBudgetTokens: 256_000,
  };
  withTempFile('{}', (path) => {
    expect(buildUserConfig(path).chat.autoCompact).toEqual(defaults);
    const autoCompact = { enabled: false, preserveFirstN: 0, workingBudgetTokens: 123456 };
    writeFileSync(path, JSON.stringify({ chat: { autoCompact } }));
    expect(buildUserConfig(path).chat.autoCompact).toEqual({ ...defaults, workingBudgetTokens: 123_456 });
  });
});
