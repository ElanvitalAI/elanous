// SUP-FEATURE-OVERLAP sim scene under bun test (seeds 1–5 · both engines · a real git repo per seed) — the pack row in
// sim-world-supervisors.yaml runs the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './feature-overlap.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`SUP-FEATURE-OVERLAP · seeds 1–5 green · ${engine}`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors', scenarioId: 'SUP-FEATURE-OVERLAP', seed: 1, engine, universeRoot: '/nonexistent-feature-overlap-universe',
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-FEATURE-OVERLAP']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'feature-overlap')?.data as { rows: Array<{ seed: number; mails: number; clash: number; abandoned: number; released: number }> }).rows;
    expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.every((r) => r.mails === 2 && r.clash === 1 && r.abandoned === 3 && r.released === 1)).toBe(true);
  }, 120_000); // 5 seeds × a real git repo (init · 7 commits · a worktree · merge-tree) on a loaded host
}
