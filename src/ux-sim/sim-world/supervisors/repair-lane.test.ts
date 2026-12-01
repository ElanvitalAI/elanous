// REPAIR-LANE sim scene under bun test (seeds 1–5 · both engines · a real git repo per seed) — the pack row in
// sim-world-supervisors.yaml runs the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './repair-lane.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`REPAIR-LANE · seeds 1–5 green · ${engine}`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors', scenarioId: 'REPAIR-LANE', seed: 1, engine, universeRoot: '/nonexistent-repair-lane-universe',
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['REPAIR-LANE']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'repair-lane')?.data as { rows: Array<Record<string, unknown>> }).rows;
    expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
    // 대표 12-01: stale-base 4 · registry 2 · semantic 1 → 6 repaired and landed (R2 twice) · 1 rework · focused only for the own-line delta
    for (const r of rows) expect({ rp: r.repaired, rw: r.rework, l: r.landed, f: r.focused }).toEqual({ rp: 7, rw: 1, l: 6, f: 'src/shared.test.ts' });
  }, 300_000); // 5 seeds × (main world 7 PRs · 3 ticks ⊕ 3 edge worlds) of real git merges, worktrees and pushes
}
