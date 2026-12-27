import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-680D86E8EFA1CA9D71DC-341-PROOF.js';

for (const seed of [1, 2, 3]) {
  test(`FU-RECOVERY-680D86E8EFA1CA9D71DC-341 remeasures the host RED, seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-680d-'));
    try {
      const ctx = {
        seed,
        scenarioId: 'GOAL-FU-RECOVERY-680D86E8EFA1CA9D71DC-341-PROOF',
        universeRoot,
        recorder: { event() {}, step() {} },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
