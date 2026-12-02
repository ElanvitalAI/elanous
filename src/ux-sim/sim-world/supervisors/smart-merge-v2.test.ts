// SUP-SMART-MERGE-V2 sim scene under bun test (seeds 1–5 · both engines · real GitWorld + restart ledger per seed).
import { describe, expect, test } from 'bun:test';
import { simWorldScenarios, smartMergeV2Scenario } from './smart-merge-v2.js';
import type { SimWorldScenarioContext } from '../types.js';

describe('SUP-SMART-MERGE-V2', () => {
  for (const engine of ['legacy', 'graph'] as const) {
    test(`SUP-SMART-MERGE-V2 · seeds 1–5 green · ${engine}`, async () => {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'SUP-SMART-MERGE-V2',
        seed: 1,
        engine,
        universeRoot: '/nonexistent-smart-merge-v2-universe',
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-SMART-MERGE-V2']);
      expect(await smartMergeV2Scenario.run(ctx)).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'smart-merge-v2')?.data as {
        rows: Array<{
          seed: number;
          bundled: number;
          closed: number;
          restacks: number;
          parkedOnFault: number;
          writeFailClosed: number;
          restartCarried: number;
          structuralCells: number;
          autoResolveRate: number;
          carryRate: number;
        }>;
      }).rows;
      expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
      for (const r of rows) {
        expect(r.bundled).toBe(4);
        expect(r.closed).toBe(4);
        expect(r.restacks).toBeGreaterThanOrEqual(1);
        expect(r.parkedOnFault).toBe(1);
        expect(r.writeFailClosed).toBe(0);
        expect(r.restartCarried).toBe(2);
        expect(r.structuralCells).toBe(1);
        expect(r.autoResolveRate).toBe(1);
        expect(r.carryRate).toBe(1);
      }
    }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
  }
});
