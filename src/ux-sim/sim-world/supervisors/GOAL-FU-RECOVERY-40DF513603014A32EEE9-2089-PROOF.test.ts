import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-40DF513603014A32EEE9-2089-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-40DF513603014A32EEE9-2089-PROOF verifies device-BROWSER single-open and reopen', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-FU-RECOVERY-40DF513603014A32EEE9-2089-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-40df-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-FU-RECOVERY-40DF513603014A32EEE9-2089-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events).toEqual([{ kind: 'fu-recovery-40df-device-browser', data: {
      firstCount: 1, secondCount: 1, totalAfterReopen: 2,
    } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
