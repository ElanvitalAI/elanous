import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './subagent-context-compaction.js';
import { createSimWorldRecorder } from '../recorder.js';

// The scene injects its own provider; the generic test fake would bypass the real scripted tool loop.
let priorFake: string | undefined;
beforeAll(() => { priorFake = process.env.ELANOUS_TEST_FAKE_LLM; delete process.env.ELANOUS_TEST_FAKE_LLM; });
afterAll(() => { if (priorFake === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM; else process.env.ELANOUS_TEST_FAKE_LLM = priorFake; });

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'subagent-context-'));
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
    expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot,
      random: () => 0, recorder, device: () => { throw new Error('No UI device'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
