import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-3d28209da3410241b151-867.js';

test('ops/FU-RECOVERY-3D28209DA3410241B151-867 routes body capsule lost failures to RUN-DOCTOR without creating a RECOVERY cell', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FU-RECOVERY-3D28209DA3410241B151-867']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-3d28-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'ops',
      scenarioId: 'FU-RECOVERY-3D28209DA3410241B151-867',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
