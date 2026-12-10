import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './readback-repeat-fold.js';

test('READBACK-REPEAT-FOLD · seeds 1..5 green · 9 concurrent failures fold into 1 incident', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-rb-fold-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'READBACK-REPEAT-FOLD',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['READBACK-REPEAT-FOLD']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'readback-repeat-fold')?.data as {
      rows: Array<{ seed: number; foldedIncidentCount: number; foldedMetaCount: number; distinctTotalIncidents: number }>;
    }).rows;
    expect(rows.map((r) => [r.seed, r.foldedIncidentCount, r.foldedMetaCount, r.distinctTotalIncidents])).toEqual([
      [1, 1, 9, 2],
      [2, 1, 9, 2],
      [3, 1, 9, 2],
      [4, 1, 9, 2],
      [5, 1, 9, 2],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
