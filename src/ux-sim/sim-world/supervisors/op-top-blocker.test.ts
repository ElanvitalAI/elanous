// OP-TURN-STATE-FIRST sim scene under bun test (seeds 1–3 inside one run) — the pack row in sim-world-supervisors.yaml runs
// the same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './op-top-blocker.js';

setDefaultTimeout(60_000); // Source: R-TST17 — three seeds × ~30 saved fed snapshot runs each (temp roots).
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('OP-TURN-STATE-FIRST · seeds 1–3 green · grace climbs at +120 · KPI 1 of 2 closed without OP', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-op-top-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'OP-TURN-STATE-FIRST', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['OP-TURN-STATE-FIRST', 'OBS-STALE-TOPBLOCKER-READY-COUNT-FED']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'op-turn-state-first')?.data as { rows: Array<Record<string, number>> }).rows;
  expect(rows.map((r) => r.seed)).toEqual([1, 2, 3]);
  for (const r of rows) {
    expect(r.climbedAt).toBe(120);
    expect(r.closed).toBe(2);
    expect(r.closedAuto).toBe(1);
  }
});

test('OBS-STALE-TOPBLOCKER-READY-COUNT · stale action expires and light fallback resumes the ledger', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-stale-blocker-')); dirs.push(universeRoot);
  const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[1]!.run(ctx)).toEqual({ ok: true });
});
