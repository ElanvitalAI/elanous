import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-op-ceo-tick-overload-door-proof.js';

test('real OP CEO tick sends overload and promotion orders on repeated runs in the same universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'op-ceo-tick-'));
  const scenario = simWorldScenarios[0]!;
  const world = 'supervisors';
  const seed = 1;
  const engine = 'graph';
  try {
    for (let run = 0; run < 2; run++) {
      const recorder = createSimWorldRecorder({ dir: universeRoot, world, engine, seed, scenario: scenario.id });
      expect(await scenario.run({
        universeRoot, world, engine, seed, recorder, scenarioId: scenario.id,
        random: () => { throw new Error('This scene does not use randomness'); },
        device: () => { throw new Error('This scene injects devices directly at the tick ports'); },
        readProduct: () => { throw new Error('This scene does not read product files'); },
      })).toEqual({ ok: true });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
