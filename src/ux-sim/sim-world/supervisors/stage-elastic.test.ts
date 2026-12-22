import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { isInsideOpsRoot, setOpsRootsForTesting } from '../../../instance/test-write-guard.js';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { parseSimWorldExpectTable, resolveSimWorldExpectation } from '../expect.js';
import { STAGES } from '../../../kit/stage-slots/index.js';
import { StageSlotsWorld } from './stage-slots.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './stage-elastic.js';
import type { SimWorldScenarioContext } from '../types.js';

test('pack loader finds each implemented scene once', () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([
    'GOAL-HETERO-M4-DONE-WHEN-PROOF', 'M4-ELASTIC-L1-PER-STAGE', 'M4-ELASTIC-SHIFT-GATE-LAND', 'M4-ELASTIC-SPOT-RECLAIM',
    'M4-ELASTIC-BUDGET-CAP', 'M4-ELASTIC-NO-SUPPLY', 'M4-ELASTIC-DAY-1208',
  ]);
  const explicit = parse(readFileSync(resolve(import.meta.dir, '../../worlds/packs/supervisors/stage-elastic.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
  const expectedRows = simWorldScenarios.map(scene => ({ id: scene.id, module: 'src/ux-sim/sim-world/supervisors/stage-elastic.ts' }));
  expect(explicit.scenarios).toEqual(expectedRows);
  expect(pack.scenarios.filter(row => row.module === 'src/ux-sim/sim-world/supervisors/stage-elastic.ts')).toEqual(expectedRows);
  const table = parseSimWorldExpectTable(readFileSync(resolve(import.meta.dir, '../../worlds/expect/supervisors/stage-elastic.json'), 'utf8'));
  for (const scene of simWorldScenarios) {
    expect(resolveSimWorldExpectation(table, null, 'supervisors', scene.id, 'graph').expected).toBe('green');
    expect(pack.scenarios.filter(row => row.id === scene.id)).toEqual([
      { id: scene.id, module: 'src/ux-sim/sim-world/supervisors/stage-elastic.ts' },
    ]);
  }
});

for (const id of ['GOAL-HETERO-M4-DONE-WHEN-PROOF', 'M4-ELASTIC-L1-PER-STAGE', 'M4-ELASTIC-SHIFT-GATE-LAND', 'M4-ELASTIC-SPOT-RECLAIM', 'M4-ELASTIC-BUDGET-CAP', 'M4-ELASTIC-NO-SUPPLY', 'M4-ELASTIC-DAY-1208']) {
  test(`${id} satisfies its production-backed scene`, async () => {
    const root = mkdtempSync('/tmp/stage-elastic-');
    try {
      expect(isInsideOpsRoot(root)).toBe(false);
      if (id === 'M4-ELASTIC-NO-SUPPLY') setOpsRootsForTesting([root]);
      const events: Array<{ name: string; data: unknown }> = [];
      const scene = simWorldScenarios.find(candidate => candidate.id === id)!;
      const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot: root,
        recorder: { event: (name: string, data: unknown) => events.push({ name, data }) }, random: () => 0.5, device: () => { throw new Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
      const result = await scene.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
      if (id === 'M4-ELASTIC-NO-SUPPLY') {
        const event = events.find(item => item.name === 'stage-elastic.no-supply')?.data as {
          reviewLedgerKey: string; reviewRows: unknown[]; observations: Array<{ review: unknown; land: unknown }>;
        };
        expect(isInsideOpsRoot(event.reviewLedgerKey)).toBe(false);
        expect(event.reviewRows).toHaveLength(9);
        expect(event.observations).toHaveLength(4);
        for (const observation of event.observations) {
          expect(observation.review).toMatchObject({ cap: 0, blocked: 'reviewer-slots' });
          expect(observation.land).toMatchObject({ cap: 0, blocked: 'host-room' });
        }
      }
    } finally {
      setOpsRootsForTesting(null);
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('sustained land waiting expands after the policy period', () => {
  const world = new StageSlotsWorld();
  world.seed(4, ['gate-a', 'gate-b']);
  world.signal(40);
  expect(world.tick().cap).toBe(4);
  world.step(5);
  world.signal(40);
  expect(world.tick().cap).toBe(12);
});

test('all pipeline stages have independent slots', () => {
  expect(STAGES).toEqual(['review', 'land', 'release', 'impl', 'test', 'author', 'fleet-impl', 'judge', 'repair', 'cheap-check', 'cleanup', 'gate', 'rail']);
});
