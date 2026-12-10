import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-judge-butler-713b47757366176c-proof.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`GOAL-ELAN-GAP-JUDGE-BUTLER-713B47757366176C-PROOF · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(`${tmpdir()}/sim-judge-butler-gap-${engine}-`);
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'GOAL-ELAN-GAP-JUDGE-BUTLER-713B47757366176C-PROOF',
        seed: 1,
        engine,
        universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-ELAN-GAP-JUDGE-BUTLER-713B47757366176C-PROOF']);
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      const rows = (events.find(e => e.kind === 'goal-elan-gap-judge-butler-713b47757366176c-proof')?.data as {
        rows: Array<{ seed: number; missingYellowSign: number; greensBefore: number; greensAfter: number; signedCount: number }>;
      }).rows;
      expect(rows.map(r => [r.seed, r.missingYellowSign])).toEqual([
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
        [5, 0],
      ]);
      for (const r of rows) {
        expect(r.signedCount).toBeGreaterThanOrEqual(1);
        expect(r.greensAfter).toBeGreaterThan(r.greensBefore);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
