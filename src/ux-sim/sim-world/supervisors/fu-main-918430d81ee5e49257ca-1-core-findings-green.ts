import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { harvestScene } from './GOAL-MISSION-AUTO-HARVEST-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-918430D81EE5E49257CA-1-CORE-FINDINGS-GREEN',
  title: 'Harvested mission titles use the goal heading',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'core-findings-proof-'));
    try {
      const { observed } = await harvestScene(root);
      const expected = [
        'SIM-MAH-CLAIMED · ready · ~/fleet-work/wt/sim-mah-claimed · SIM-MAH-CLAIMED title',
        'SIM-MAH-CODEX-401 · ready · ~/fleet-work/wt/sim-mah-codex-401 · SIM-MAH-CODEX-401 title',
        'SIM-MAH-GH-DOWN · ready · ~/fleet-work/wt/sim-mah-gh-down · SIM-MAH-GH-DOWN title',
        'SIM-MAH-HEAD-MOVED · ready · ~/fleet-work/wt/sim-mah-head-moved · SIM-MAH-HEAD-MOVED title',
        'SIM-MAH-SHIP · ready · ~/fleet-work/wt/sim-mah-ship · SIM-MAH-SHIP title',
        'SIM-MAH-STACKED · draft · ~/fleet-work/wt/sim-mah-stacked · SIM-MAH-STACKED title',
      ];
      ctx.recorder.event('core-findings-harvest', { shipped: observed.shipped });
      return JSON.stringify(observed.shipped) === JSON.stringify(expected)
        ? { ok: true } : { ok: false, reason: 'harvested titles differ', diff: JSON.stringify(observed.shipped) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
