import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-review-loop-52a7e58ee861cee0-proof.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(`${tmpdir()}/sim-rl-settle-${engine}-`);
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
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'goal-elan-gap-review-loop-52a7e58ee861cee0-proof')?.data as {
        rows: Array<{ seed: number; missingOrgans: number; brainSawSettle: boolean; initialSettleChoices: number }>;
      }).rows;
      expect(rows.map((r) => [r.seed, r.missingOrgans, r.brainSawSettle, r.initialSettleChoices])).toEqual([
        [1, 0, true, 10],
        [2, 0, true, 10],
        [3, 0, true, 10],
        [4, 0, true, 10],
        [5, 0, true, 10],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
