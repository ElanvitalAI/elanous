import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pipeline-output-drop-escalation.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`PIPELINE-OUTPUT-DROP-ESCALATION · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-pipeline-drop-${engine}-`));
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'guardian',
        scenarioId: 'PIPELINE-OUTPUT-DROP-ESCALATION',
        seed: 1,
        engine,
        universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['PIPELINE-OUTPUT-DROP-ESCALATION']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'pipeline-output-drop-escalation')?.data as {
        rows: Array<{ seed: number; detectDelayMin: number; jointRows: number; writeFailRecorded: boolean }>;
      }).rows;
      expect(rows.map((r) => [r.seed, r.jointRows, r.writeFailRecorded])).toEqual([
        [1, 2, true],
        [2, 2, true],
        [3, 2, true],
        [4, 2, true],
        [5, 2, true],
      ]);
      for (const r of rows) expect(r.detectDelayMin).toBeLessThanOrEqual(10);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
