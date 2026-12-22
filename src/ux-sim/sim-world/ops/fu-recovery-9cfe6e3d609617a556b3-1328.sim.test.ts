import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-9cfe6e3d609617a556b3-1328.js';

test('ops/FU-RECOVERY-9CFE6E3D609617A556B3-1328 terminal failed worker rows do not trigger Body hand-tab: failed', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FU-RECOVERY-9CFE6E3D609617A556B3-1328']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-9cfe-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'ops',
      scenarioId: 'FU-RECOVERY-9CFE6E3D609617A556B3-1328',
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
