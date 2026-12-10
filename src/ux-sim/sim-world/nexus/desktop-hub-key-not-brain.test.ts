import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { buildUserConfig } from '../../../user-config.js';
import { checkSetupStatus } from '../../../nexus/setup-status.js';
import { loadAiConnectPolicy } from '../../../onboarding/ai-connect.js';

test('runtime provider key is recognized without llm.apiKey', () => {
  const root = mkdtempSync(join(tmpdir(), 'hub-key-'));
  const name = loadAiConnectPolicy().providers.find(p => p.keyProvider === 'anthropic')!.keyEnv;
  const prior = process.env[name];
  setElanousConfigDir(root);
  try {
    process.env[name] = 'sim-key';
    _resetKeyCacheForTests();
    const cfg = buildUserConfig();
    cfg.llm = { ...cfg.llm, provider: 'anthropic', apiKey: '' };
    const result = checkSetupStatus({ cfg, pwaBuilt: true });
    expect(result.required.find(item => item.id === 'llm')?.passed).toBe(true);
  } finally {
    if (prior === undefined) delete process.env[name]; else process.env[name] = prior;
    _resetKeyCacheForTests();
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
