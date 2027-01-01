import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from '../fleet/captain-spreads-grids-resize.js';

test('CAPTAIN-SPREADS-GRIDS-RESIZE proves bounded recovery and waiting', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-resize-'));
  const scene = simWorldScenarios[0]!;
  try {
    const ctx = { world: 'fleet', scenarioId: scene.id, seed: 1, engine: 'graph', universeRoot: root,
      recorder: createSimWorldRecorder({ dir: root, world: 'fleet', scenario: scene.id, engine: 'graph', seed: 1 }), random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: src/ux-sim/sim-world/fleet/captain-spreads-grids.sim.test.ts
}, 240_000);
