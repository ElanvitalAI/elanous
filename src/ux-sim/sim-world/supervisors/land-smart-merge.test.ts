// LAND-SMART-MERGE-REGISTRY sim scene under bun test (seeds 1–5 · both engines · a real git repo per seed) — the pack row in
// sim-world-supervisors.yaml runs the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-smart-merge.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`LAND-SMART-MERGE-REGISTRY · seeds 1–5 green · ${engine}`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors', scenarioId: 'LAND-SMART-MERGE-REGISTRY', seed: 1, engine, universeRoot: '/nonexistent-land-smart-merge-universe',
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['LAND-SMART-MERGE-REGISTRY']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'land-smart-merge-registry')?.data as { rows: Array<Record<string, number>> }).rows;
    expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
    // 대표 12-01: predict 3 · run-doctor 2 · review auto 2 / semantic 1 · auto-merged 3 ⊕ rework 1 · landed 4 · refusals 0
    for (const r of rows) {
      expect({ p: r.predictions, d: r.doctorAlerts, ra: r.reviewAuto, rs: r.reviewSemantic, am: r.autoMerged, sc: r.semanticConflicts, l: r.landed, rn: r.refusedNotAuto, c: r.churnSignal })
        .toEqual({ p: 3, d: 2, ra: 2, rs: 1, am: 3, sc: 1, l: 4, rn: 0, c: 1 });
    }
  }, 180_000); // 5 seeds × a real git world (bare origin · 4 clones · 4 branches · up to 9 land ticks with real merges and smart-merge refreshes)
}
