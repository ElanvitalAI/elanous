// STEWARDS-LIVE sim scene under bun test (seeds 1–5 · both engines) — the pack row in sim-world-supervisors.yaml runs the same
// module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './stewards-live.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

for (const engine of ['legacy', 'graph'] as const) {
  test(`SUP-STEWARDS-LIVE · seeds 1–5 green · ${engine}`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-stewards-live-${engine}-`)); dirs.push(universeRoot);
    const ctx = {
      world: 'supervisors', scenarioId: 'SUP-STEWARDS-LIVE', seed: 1, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-STEWARDS-LIVE']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'stewards-live')?.data as { rows: Array<{ seed: number; opMails: number; staffed: number }> }).rows;
    expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.every((r) => r.opMails <= 20 && r.staffed >= 12)).toBe(true);
  }, 60_000); // 5 seeds × 6 real ticks on sqlite ledgers — over bun's 5 s default on a loaded host
}
