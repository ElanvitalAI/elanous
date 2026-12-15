import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './bottleneck-doctor-rx-row-and-probes.js';
import { simWorldScenarios as repairScenes } from './GOAL-LAND-REPAIR-46277-PROOF.js';

for (const scenario of [...simWorldScenarios, ...repairScenes]) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'doctor-rx-scene-'));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 20_000); // 출처: cos-capacity.yaml probe limits and the live replay of two doctor ticks.
}
