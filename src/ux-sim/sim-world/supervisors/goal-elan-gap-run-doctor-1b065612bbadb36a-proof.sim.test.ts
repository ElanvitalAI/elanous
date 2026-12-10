import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-run-doctor-1b065612bbadb36a-proof.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`GOAL-ELAN-GAP-RUN-DOCTOR-1B065612BBADB36A-PROOF · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(`${tmpdir()}/sim-rd-probe-zombie-${engine}-`);
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'GOAL-ELAN-GAP-RUN-DOCTOR-1B065612BBADB36A-PROOF',
        seed: 1,
        engine,
        universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-ELAN-GAP-RUN-DOCTOR-1B065612BBADB36A-PROOF']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'goal-elan-gap-run-doctor-1b065612bbadb36a-proof')?.data as {
        rows: Array<{ seed: number; missingOrgans: number; brainSawProbeZombie: boolean }>;
      }).rows;
      expect(rows.map((r) => [r.seed, r.missingOrgans, r.brainSawProbeZombie])).toEqual([
        [1, 0, true],
        [2, 0, true],
        [3, 0, true],
        [4, 0, true],
        [5, 0, true],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
