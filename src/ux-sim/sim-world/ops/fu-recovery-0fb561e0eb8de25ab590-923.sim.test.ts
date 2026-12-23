import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-0fb561e0eb8de25ab590-923.js';

test('ops/FU-RECOVERY-0FB561E0EB8DE25AB590-923 routes body capsule refused incidents to RUN-DOCTOR without creating a RECOVERY cell', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FU-RECOVERY-0FB561E0EB8DE25AB590-923']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-0fb5-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'ops',
      scenarioId: 'FU-RECOVERY-0FB561E0EB8DE25AB590-923',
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
