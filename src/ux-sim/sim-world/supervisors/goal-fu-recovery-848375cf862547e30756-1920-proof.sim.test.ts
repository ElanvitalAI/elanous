import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRepairDiffNamingRegression } from './goal-fu-recovery-848375cf862547e30756-1920-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('FU-RECOVERY-848375CF862547E30756-1920 repair-diff refusal names the outside files', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-1920-'));
  try {
    const result = await runRepairDiffNamingRegression({
      seed: 1,
      scenarioId: 'GOAL-FU-RECOVERY-848375CF862547E30756-1920-PROOF',
      universeRoot,
      recorder: { event() {}, step() {} } as unknown as SimWorldScenarioContext['recorder'],
    } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
