import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHostEnvSuspectedRegression } from '../ops/fail-struct-332d5c4357b7e9e429a7-265.js';
import type { SimWorldScenarioContext } from '../types.js';

test('FAIL-STRUCT-332D5C4357B7E9E429A7-265 host verdict checks scope by main, mode, and non-infra', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fail-struct-332d-'));
  try {
    const result = await runHostEnvSuspectedRegression({
      seed: 1,
      scenarioId: 'GOAL-FAIL-STRUCT-332D5C4357B7E9E429A7-265-PROOF',
      universeRoot,
      recorder: { event() {}, step() {} } as unknown as SimWorldScenarioContext['recorder'],
    } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
