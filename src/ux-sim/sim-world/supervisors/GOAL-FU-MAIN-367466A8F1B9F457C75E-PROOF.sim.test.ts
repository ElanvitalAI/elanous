import { expect, test } from 'bun:test';
import { setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-367466A8F1B9F457C75E-PROOF.js';

setDefaultTimeout(120_000);

test('the preflight fixture typechecks and removal reproduces the missing reader', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'preflight-reader-proof-'));
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: simWorldScenarios[0]!.id, engine: 'legacy', seed: 1 });
    const result = await simWorldScenarios[0]!.run({ world: 'supervisors', scenarioId: simWorldScenarios[0]!.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('No device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
