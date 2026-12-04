// CHAIN-CUT-USER-CONFIG — the two late-bound specifiers that keep user-config.ts out of the import tangle still load the real modules.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as llm from './llm.js';
import { AGY_ACP_HAND_SPEC } from './acp/acp-hand-runner.js';
import { ACP_LLM_BACKENDS } from './llm/acp-llm/backends.js';
import { LLM_MODULE } from './user-config.js';

describe('user-config late-bound seams', () => {
  test('LLM_MODULE resolves (from src/) to llm.ts with the two functions resolveActiveProvider calls', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(join(import.meta.dir, LLM_MODULE)) as typeof llm;
    expect(mod.decideProviderForConfig).toBe(llm.decideProviderForConfig);
    expect(mod.getProvider).toBe(llm.getProvider);
  });

  test('the agy ACP spec loader still returns the hand runner spec', async () => {
    expect(await ACP_LLM_BACKENDS.agy.spec()).toBe(AGY_ACP_HAND_SPEC);
  });

  test('no literal path back into llm.ts / acp-hand-runner returns in the two files', () => {
    const uc = readFileSync(join(import.meta.dir, 'user-config.ts'), 'utf8');
    const acp = readFileSync(join(import.meta.dir, 'llm', 'acp-llm', 'backends.ts'), 'utf8');
    expect(/(?:require|import)\(['"]\.\/llm\.js['"]\)/.test(uc)).toBe(false);
    expect(/(?:require|import)\(['"][./]*acp\/acp-hand-runner\.js['"]\)/.test(acp)).toBe(false);
  });
});
