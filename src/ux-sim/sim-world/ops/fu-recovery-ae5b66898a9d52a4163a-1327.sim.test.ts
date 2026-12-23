import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-ae5b66898a9d52a4163a-1327.js';

test('ops/FU-RECOVERY-AE5B66898A9D52A4163A-1327 routes stalled seat-tab hand-tab failures to RUN-DOCTOR without creating a RECOVERY cell', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FU-RECOVERY-AE5B66898A9D52A4163A-1327']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-ae5b-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'ops',
      scenarioId: 'FU-RECOVERY-AE5B66898A9D52A4163A-1327',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
