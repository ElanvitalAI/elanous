import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/refusal-names-the-real-wall.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

for (const seed of [1, 2]) test(`fleet/REFUSAL-NAMES-THE-REAL-WALL seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'real-wall-'));
  try {
    const ctx = { universeRoot, seed, world: 'fleet', scenarioId: 'REFUSAL-NAMES-THE-REAL-WALL', engine: 'graph', recorder: { step() {}, event() {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
