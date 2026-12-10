import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './wip1-release-merged-land-repair.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`WIP1-RELEASE-MERGED-LAND-REPAIR · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-wip1-repair-${engine}-`));
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'WIP1-RELEASE-MERGED-LAND-REPAIR',
        seed: 1,
        engine,
        universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['WIP1-RELEASE-MERGED-LAND-REPAIR']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'wip1-release-merged-land-repair')?.data as { rows: Array<{ seed: number; closedCount: number }> }).rows;
      expect(rows.map((r) => [r.seed, r.closedCount])).toEqual([
        [1, 2],
        [2, 2],
        [3, 2],
        [4, 2],
        [5, 2],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
