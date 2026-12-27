import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as llm from '../../../llm.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './immune-memory-llm-zero-reinject.js';

for (const seed of [1, 2, 3]) test(`IMMUNE-MEMORY-LLM-ZERO-REINJECT seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'immune-reinject-'));
  const calls = [spyOn(llm, 'streamLLM'), spyOn(llm, 'streamLLMWithTools')];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    for (const call of calls) expect(call.mock.calls.length, `expected 0 model calls; observed ${call.mock.calls.length}`).toBe(0);
  } finally {
    for (const call of calls) call.mockRestore();
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
