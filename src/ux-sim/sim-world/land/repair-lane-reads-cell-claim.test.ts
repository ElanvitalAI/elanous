import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './repair-lane-reads-cell-claim.js';

test('land/REPAIR-LANE-READS-CELL-CLAIM pack and expect table are wired and green', () => {
  const pack = parse(
    readFileSync(join(import.meta.dir, '../../worlds/packs/land/repair-lane-reads-cell-claim.yaml'), 'utf8'),
  ) as {
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('land');
  expect(pack.scenarios).toEqual([
    { id: 'REPAIR-LANE-READS-CELL-CLAIM', module: 'src/ux-sim/sim-world/land/repair-lane-reads-cell-claim.ts' },
  ]);
  const table = JSON.parse(
    readFileSync(join(import.meta.dir, '../../worlds/expect/land/repair-lane-reads-cell-claim.json'), 'utf8'),
  ) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['land/REPAIR-LANE-READS-CELL-CLAIM']?.expect).toBe('green');
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`land/REPAIR-LANE-READS-CELL-CLAIM (${engine}) passes seeds 1..5`, async () => {
    const scenario = simWorldScenarios[0]!;
    for (const seed of [1, 2, 3, 4, 5]) {
      const root = mkdtempSync(join(tmpdir(), `repair-claim-${engine}-${seed}-`));
      try {
        const events: Array<{ name: string; data: unknown }> = [];
        const ctx: SimWorldScenarioContext = {
          world: 'land',
          scenarioId: scenario.id,
          seed,
          engine,
          universeRoot: root,
          recorder: {
            ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'land', scenario: scenario.id, seed, engine }),
            event: (name, data) => events.push({ name, data }),
          },
          random: () => 0.5,
          device: () => { throw new Error('no devices'); },
          readProduct: () => { throw new Error('Unexpected product read'); },
        };
        const out = await scenario.run(ctx);
        expect(out).toEqual({ ok: true });
        expect(events.some((e) => e.name === 'land.repair-lane-reads-cell-claim')).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
}
