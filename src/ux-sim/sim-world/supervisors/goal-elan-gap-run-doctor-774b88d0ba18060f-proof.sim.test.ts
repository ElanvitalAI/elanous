import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-run-doctor-774b88d0ba18060f-proof.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`GOAL-ELAN-GAP-RUN-DOCTOR-774B88D0BA18060F-PROOF · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(`${tmpdir()}/sim-rd-diagnose-${engine}-`);
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'GOAL-ELAN-GAP-RUN-DOCTOR-774B88D0BA18060F-PROOF',
        seed: 1,
        engine,
        universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-ELAN-GAP-RUN-DOCTOR-774B88D0BA18060F-PROOF']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'goal-elan-gap-run-doctor-774b88d0ba18060f-proof')?.data as {
        rows: Array<{ seed: number; missingOrgans: number; brainSawDiagnose: boolean; initialKpi: number; recoveredKpi: number; readErrRecorded?: boolean; writeErrRecorded?: boolean; emptyKpiRecorded?: boolean }>;
      }).rows;
      expect(rows.map((r) => [r.seed, r.missingOrgans, r.brainSawDiagnose])).toEqual([
        [1, 0, true],
        [2, 0, true],
        [3, 0, true],
        [4, 0, true],
        [5, 0, true],
      ]);
      for (const r of rows) {
        expect(r.initialKpi).toBeLessThan(0.5);
        expect(r.recoveredKpi).toBeGreaterThanOrEqual(0.5);
        expect(r.readErrRecorded).toBe(true);
        expect(r.writeErrRecorded).toBe(true);
        expect(r.emptyKpiRecorded).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
