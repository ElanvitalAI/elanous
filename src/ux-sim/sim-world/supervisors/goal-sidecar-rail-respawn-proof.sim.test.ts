import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-sidecar-rail-respawn-proof.js';

test('supervisors/GOAL-SIDECAR-RAIL-RESPAWN-PROOF pack and expect entries are wired and green', () => {
  const pack = parse(
    readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/goal-sidecar-rail-respawn-proof.yaml'), 'utf8'),
  ) as {
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('supervisors');
  expect(pack.scenarios).toEqual([
    { id: 'GOAL-SIDECAR-RAIL-RESPAWN-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-sidecar-rail-respawn-proof.ts' },
  ]);
  const table = JSON.parse(
    readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/goal-sidecar-rail-respawn-proof.json'), 'utf8'),
  ) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['supervisors/GOAL-SIDECAR-RAIL-RESPAWN-PROOF']?.expect).toBe('green');
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`supervisors/GOAL-SIDECAR-RAIL-RESPAWN-PROOF (${engine}) passes seeds 1..5`, async () => {
    const scenario = simWorldScenarios[0]!;
    for (const seed of [1, 2, 3, 4, 5]) {
      const root = mkdtempSync(join(tmpdir(), `sidecar-respawn-${engine}-${seed}-`));
      try {
        const events: Array<{ name: string; data: unknown }> = [];
        const ctx: SimWorldScenarioContext = {
          world: 'supervisors',
          scenarioId: scenario.id,
          seed,
          engine,
          universeRoot: root,
          recorder: {
            ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: scenario.id, seed, engine }),
            event: (name, data) => events.push({ name, data }),
          },
          random: () => 0.5,
          device: () => { throw new Error('no devices'); },
          readProduct: () => { throw new Error('Unexpected product read'); },
        };
        const out = await scenario.run(ctx);
        expect(out).toEqual({ ok: true });
        expect(events.some((e) => e.name === 'sidecar.rail-respawn.proof')).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 120_000); // Source: SIDECAR-RAIL-RESPAWN spawns real Bun sidecar child processes across 5 seeds; loaded host budget matching test/rules-contract.test.ts:173.
}
