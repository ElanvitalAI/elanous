import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-REVIEW-SHOWS-NEIGHBOR-FILES.js';

setDefaultTimeout(120_000);
const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

for (const seed of [1, 2]) {
  test(`OPEN-FINDINGS-CLOSED-REVIEW-SHOWS-NEIGHBOR-FILES runs both shipped review routes in an isolated universe (seed ${seed})`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-neighbor-files-${seed}-`));
    tempRoots.push(universeRoot);
    const events: string[] = [];
    const ctx = {
      world: 'review',
      scenarioId: 'OPEN-FINDINGS-CLOSED-REVIEW-SHOWS-NEIGHBOR-FILES',
      seed,
      engine: 'legacy',
      universeRoot,
      recorder: { event: (kind: string) => events.push(kind) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;

    const previousStateDir = process.env.ELANOUS_STATE_DIR;
    const previousStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const previousDispatch = process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
    const previousSim = process.env.ELANOUS_SIM_UNIVERSE;
    process.env.ELANOUS_CAPSULE_PROD_DISPATCH = '1';
    process.env.ELANOUS_SIM_UNIVERSE = '1';
    try {
      expect(simWorldScenarios).toHaveLength(1);
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(process.env.ELANOUS_STATE_DIR).toBe(previousStateDir);
      expect(process.env.ELANOUS_STATE_DIR_SOURCE).toBe(previousStateDirSource);
      expect(events).toContain('neighbor-files');
      expect(events).toContain('simkit.metric');
    } finally {
      if (previousDispatch === undefined) delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
      else process.env.ELANOUS_CAPSULE_PROD_DISPATCH = previousDispatch;
      if (previousSim === undefined) delete process.env.ELANOUS_SIM_UNIVERSE;
      else process.env.ELANOUS_SIM_UNIVERSE = previousSim;
    }
  });
}
