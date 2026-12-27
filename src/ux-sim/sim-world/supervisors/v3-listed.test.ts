// JUDGE-BUTLER-V3-LISTED sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml
// runs the same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './v3-listed.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SUP-V3-LISTED · seeds 1–5 green', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-v3-listed-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'SUP-V3-LISTED', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-V3-LISTED']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = events.filter((e) => e.kind === 'sup:v3-listed').map((e) => e.data as {
    seed: number; butler: { kpi: string };
    guardian: { kpi: string; kpiOk: boolean | null; lastTickAt: string | null };
    guardianUnread: { kpi: string; kpiOk: boolean | null; lastTickAt: string | null };
  });
  for (const row of rows) {
    expect(row.butler.kpi).toContain(`greens_per_hour ${9 + row.seed} /h (목표 ≥ 10) 충족`);
    expect(row.butler.kpi).toContain('frozen_hands 1 (목표 ≤ 0) 위반');
    expect(row.butler.kpi).toContain('live_wait_cells 0 (목표 ≤ 0) 충족');
    expect(row.guardian.kpi).toContain('subs_kpi_breached 2 서브 (목표 ≤ 0) 위반 · hand_utilization 0.42 비율 (목표 ≥ 0.5) 위반 · hand_ready_per_idle 3.5 칸/손 (목표 ≤ 2) 위반 · hand_first_turn_fail_rate 0 비율 (목표 ≤ 0.2) 충족');
    expect(row.guardian).toMatchObject({ kpiOk: false, lastTickAt: null }); // #53027: firstSource (room-flow.json) is not seeded in this world
    expect(row.guardianUnread.kpi.split(' · ').every((seg) => seg.includes('? ') && seg.endsWith('모름'))).toBe(true);
    expect(row.guardianUnread).toMatchObject({ kpiOk: null, lastTickAt: null });
  }
});
