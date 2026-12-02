// SUP-FEATURE-OVERLAP-AT-CLAIM sim scene under bun test (seeds 1–5 · both engines · temp SQLite + real git repo per seed).
import { describe, expect, test } from 'bun:test';
import { featureOverlapAtClaimScenario, simWorldScenarios } from './feature-overlap-at-claim.js';
import type { SimWorldScenarioContext } from '../types.js';

describe('SUP-FEATURE-OVERLAP-AT-CLAIM', () => {
  for (const engine of ['legacy', 'graph'] as const) {
    test(`SUP-FEATURE-OVERLAP-AT-CLAIM · seeds 1–5 green · ${engine}`, async () => {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'SUP-FEATURE-OVERLAP-AT-CLAIM',
        seed: 1,
        engine,
        universeRoot: '/nonexistent-feature-overlap-at-claim-universe',
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-FEATURE-OVERLAP-AT-CLAIM']);
      expect(await featureOverlapAtClaimScenario.run(ctx)).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'feature-overlap-at-claim')?.data as {
        rows: Array<{ seed: number; bundled: boolean; predecessorGated: boolean; hotDemoted: boolean; earlyTriggered: number; semanticCards: number; overlapMails: number }>;
      }).rows;
      expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
      for (const r of rows) {
        expect(r.bundled).toBe(true);
        expect(r.predecessorGated).toBe(true);
        expect(r.hotDemoted).toBe(true);
        expect(r.earlyTriggered).toBeGreaterThanOrEqual(1);
        expect(r.semanticCards).toBe(2);
        expect(r.overlapMails).toBe(0);
      }
    }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
  }
});
