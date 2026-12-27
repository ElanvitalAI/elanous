import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { loadSimWorldPack } from '../src/ux-sim/sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../src/ux-sim/sim-world/world-registry.js';

const sceneIds = {
  enterprise: 'ENTERPRISE-FINAL-ANSWER-SUPPLEMENT-NOT-CUT-BY-LENGTH',
  supervisors: 'FINAL-ANSWER-SUPPLEMENT-NOT-CUT-BY-LENGTH',
} as const;

test('enterprise and supervisors register the final-answer supplement through matching scenario modules', async () => {
  for (const [world, id] of Object.entries(sceneIds)) {
    const row = loadSimWorldPack(world as keyof typeof sceneIds, DEFAULT_SIM_WORLD_PACK_ROOT)
      .scenarios.find((scenario) => scenario.id === id);
    expect(row).toBeDefined();
    if (!row) throw new Error(`missing ${world} registration for ${id}`);

    const modulePath = join(process.cwd(), row.module!);
    const module = await import(modulePath) as { simWorldScenarios?: readonly { id: string }[] };
    expect(module.simWorldScenarios?.some((scenario) => scenario.id === id)).toBe(true);
  }
});
