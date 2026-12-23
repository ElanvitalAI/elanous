import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHostEnvSuspectedRegression } from '../ops/fail-struct-332d5c4357b7e9e429a7-265.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisors/GOAL-FU-RECOVERY-10F17CDD5D2695252E7B-225-PROOF keeps the landed host-verdict scope', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-10f1-'));
  try {
    const result = await runHostEnvSuspectedRegression({
      seed: 1,
      scenarioId: 'GOAL-FU-RECOVERY-10F17CDD5D2695252E7B-225-PROOF',
      universeRoot,
      recorder: { event() {}, step() {} } as unknown as SimWorldScenarioContext['recorder'],
    } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
