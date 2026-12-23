import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-E878AAB4B5EFF76086C0-293-PROOF.js';

for (const seed of [1, 2]) {
  test(`FU-RECOVERY-E878AAB4B5EFF76086C0-293 keeps a stale-base GREEN off the host class, seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-e878-'));
    try {
      const ctx = {
        seed,
        scenarioId: 'GOAL-FU-RECOVERY-E878AAB4B5EFF76086C0-293-PROOF',
        universeRoot,
        recorder: { event() {}, step() {} },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
