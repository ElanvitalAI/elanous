import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-review-loop-52a7e58ee861cee0-proof.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(`${tmpdir()}/sim-review-loop-settle-${engine}-`);
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF',
        seed: 1,
        engine,
        universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find(e => e.kind === 'goal-elan-gap-review-loop-52a7e58ee861cee0-proof')?.data as {
        rows: Array<{ seed: number; initialSettleChoices: number; releasedSlots: number; settledRows: number; missingOrgans: number; brainSawSettle: boolean }>;
      }).rows;
      expect(rows.map(r => r.seed)).toEqual([1, 2, 3, 4, 5]);
      for (const r of rows) {
        expect(r.missingOrgans).toBe(0);
        expect(r.brainSawSettle).toBe(true);
        expect(r.initialSettleChoices).toBeGreaterThanOrEqual(1);
        expect(r.releasedSlots).toBeGreaterThanOrEqual(10);
        expect(r.settledRows).toBeGreaterThanOrEqual(5);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
}
