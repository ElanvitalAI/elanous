// SIM-WORLD memory · MEMORY-STEWARD-LOOP (0.4.2 P0) — 5 seeds × both engines (legacy + graph) via real sim-world kernel.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (5 seeds × 2 engines)
const SEEDS = [1, 2, 3, 4, 5] as const;
const SCENES = ['MX4-STEWARD-CANARY', 'MEMORY-STEWARD-LOOP-E4', 'MEMORY-STEWARD-LOOP-FAULTS', 'MEMORY-STEWARD-SERIES-FLOOD'] as const;

for (const scene of SCENES) {
  test(`${scene} passes across seeds 1-5 on both legacy and graph engines via runSimWorlds`, async () => {
    const root = mkdtempSync(join(tmpdir(), `memory-steward-sim-${scene}-`));
    try {
      for (const seed of SEEDS) {
        const result = await runSimWorlds({
          worldId: 'memory',
          seed,
          engine: 'both',
          only: scene,
          stateRoot: root,
          runId: `test-${scene}-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.scenarios.map(({ scenario, engine, verdict, observedReason }) => [scenario, engine, verdict, observedReason ?? null])).toEqual([
          [scene, 'legacy', 'pass', null],
          [scene, 'graph', 'pass', null],
        ]);
        expect(result.ok).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
