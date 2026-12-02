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
  expect(rows.map((r) => [r.seed, r.butler.kpi])).toEqual([1, 2, 3, 4, 5].map((s) => [s, `greens_per_hour ${9 + s} /h (목표 ≥ 10) 충족 · frozen_hands 1 (목표 ≤ 0) 위반 · live_wait_cells 0 (목표 ≤ 0) 충족`]));
  for (const row of rows) {
    expect(row.guardian).toMatchObject({ kpi: 'subs_kpi_breached 2 서브 (목표 ≤ 0) 위반 · hand_utilization 0.42 비율 (목표 ≥ 0.5) 위반 · hand_ready_per_idle 3.5 칸/손 (목표 ≤ 2) 위반 · hand_first_turn_fail_rate 0 비율 (목표 ≤ 0.2) 충족 · land_slot_wait_p50 ? 건 (목표 ≤ 2) 모름 · test_slot_wait_p50 ? 건 (목표 ≤ 2) 모름 · impl_slot_wait_p50 ? 건 (목표 ≤ 4) 모름 · review_slot_wait_p50 ? 건 (목표 ≤ 2) 모름 · release_slot_wait_p50 ? 건 (목표 ≤ 1) 모름 · burst_hosts_ready ? 호스트 (목표 ≥ 1) 모름 · out_of_policy_model_tabs ? 탭 (목표 ≤ 0) 모름', kpiOk: false, lastTickAt: '2026-11-28T10:18:06.860Z' });
    expect(row.guardianUnread).toMatchObject({ kpi: 'subs_kpi_breached ? 서브 (목표 ≤ 0) 모름 · hand_utilization ? 비율 (목표 ≥ 0.5) 모름 · hand_ready_per_idle ? 칸/손 (목표 ≤ 2) 모름 · hand_first_turn_fail_rate ? 비율 (목표 ≤ 0.2) 모름 · land_slot_wait_p50 ? 건 (목표 ≤ 2) 모름 · test_slot_wait_p50 ? 건 (목표 ≤ 2) 모름 · impl_slot_wait_p50 ? 건 (목표 ≤ 4) 모름 · review_slot_wait_p50 ? 건 (목표 ≤ 2) 모름 · release_slot_wait_p50 ? 건 (목표 ≤ 1) 모름 · burst_hosts_ready ? 호스트 (목표 ≥ 1) 모름 · out_of_policy_model_tabs ? 탭 (목표 ≤ 0) 모름', kpiOk: null, lastTickAt: null });
  }
});
