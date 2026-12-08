import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserConfig, saveUserConfig } from '../user-config.js';
import type { ChatAutoCompactConfig } from './chat.js';

type RetiredSettings = Pick<
  ChatAutoCompactConfig,
  'enabled' | 'triggerRatio' | 'preserveLastN' | 'preserveFirstN' | 'partial'
>;

test('loads old config with all five retired auto-compact paths and saves only active settings', () => {
  const retired: RetiredSettings = {
    enabled: false,
    triggerRatio: 0.67,
    preserveLastN: 12,
    preserveFirstN: 3,
    partial: false,
  };
  const root = mkdtempSync(join(tmpdir(), 'eln-retired-auto-compact-'));
  try {
    const path = join(root, 'config.json');
    const active = { workingBudgetTokens: 384_000, summarizerModel: 'synthetic-summary' };
    writeFileSync(path, JSON.stringify({ chat: { autoCompact: { ...retired, ...active } } }));

    const config = buildUserConfig(path);
    const expected = {
      enabled: true,
      triggerRatio: 0.85,
      preserveLastN: 4,
      preserveFirstN: 1,
      partial: true,
      ...active,
    };
    expect(config.chat.autoCompact).toEqual(expected);

    saveUserConfig(config, path);
    expect(JSON.parse(readFileSync(path, 'utf8')).chat.autoCompact).toEqual(active);
    expect(buildUserConfig(path).chat.autoCompact).toEqual(expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
