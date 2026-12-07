import { expect, test } from 'bun:test';
import { buildUserConfig, rotateNextProvider as legacyRotate } from '../user-config.js';
import { rotateNextProvider } from './rotation.js';
import type { RotationEntry, UserConfig } from './types.js';

test('provider rotation has a focused module and keeps the legacy API', () => {
  const first: RotationEntry = { provider: 'auto', label: 'First' };
  const second: RotationEntry = { provider: 'auto', label: 'Second', model: 'synthetic-model' };
  const defaults = buildUserConfig('/dev/null');
  const config: UserConfig = {
    ...defaults,
    llm: { ...defaults.llm, provider: first.provider, rotation: [first, second] },
  };

  expect(legacyRotate).toBe(rotateNextProvider);
  const result = rotateNextProvider(config);
  expect(result.entry).toBe(second);
  expect(result.cfg.llm.model).toBe(second.model);
  expect(config.llm).not.toBe(result.cfg.llm);
});
