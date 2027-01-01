import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-fu-recovery-cdd943982cb8e854e5e2-18291-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a stale repair gets the pinned base and can recover without dropping either history', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-base-18291-'));
  try {
    const result = await simWorldScenarios[0]!.run({ seed: 1, scenarioId: 'GOAL-FU-RECOVERY-CDD943982CB8E854E5E2-18291-PROOF', universeRoot,
      recorder: { event() {}, step() {} } as unknown as SimWorldScenarioContext['recorder'] } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
