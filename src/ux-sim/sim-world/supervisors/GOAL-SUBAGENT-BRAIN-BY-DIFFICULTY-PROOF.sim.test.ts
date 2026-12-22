import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SUBAGENT-BRAIN-BY-DIFFICULTY-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

const expectations = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/subagent-brain-by-difficulty.json'), 'utf8'));
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'subagent-brain-proof-'));
  const prior = process.env.ELANOUS_TEST_FAKE_LLM;
  const mode = process.env.ELANOUS_LLM_MODE;
  // Only synthetic providers enter these scenes; keep the spot universe marker intact.
  process.env.ELANOUS_LLM_MODE = 'real';
  delete process.env.ELANOUS_TEST_FAKE_LLM;
  try {
    expect(expectations.entries[`supervisors/${scene.id}`].expect).toBe('green');
    const result = await scene.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    if (prior === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM; else process.env.ELANOUS_TEST_FAKE_LLM = prior;
    if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
