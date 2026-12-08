// PRINCIPLES-DOOR sim scene under bun test (seeds 1–5 · both engines) — the pack row in sim-world-supervisors.yaml runs the same
// module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './principles-door.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

for (const engine of ['legacy', 'graph'] as const) {
  test(`PRINCIPLES-DOOR · ${engine} · seeds 1–5 green`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-principles-door-${engine}-`)); dirs.push(universeRoot);
    const ctx = {
      world: 'supervisors', scenarioId: 'PRINCIPLES-DOOR', seed: 1, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['PRINCIPLES-DOOR']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'principles-door')?.data as { rows: Array<{ seed: number; d1: string; d2: string; d3: string; d4: { fuCells: number; edgeLines: number }; d5: { add: string; set: string } }> }).rows;
    expect(rows.map((r) => [r.seed, r.d1, r.d2, r.d3, r.d4.fuCells, r.d4.edgeLines, r.d5.add])).toEqual([
      [1, 'refused', 'test', 'refuse', 0, 0, 'refused'], [2, 'refused', 'test', 'refuse', 0, 0, 'refused'], [3, 'refused', 'test', 'refuse', 0, 0, 'refused'],
      [4, 'refused', 'test', 'refuse', 0, 0, 'refused'], [5, 'refused', 'test', 'refuse', 0, 0, 'refused'],
    ]);
    // the existing-cell set warns while the shipped «기존 칸 doneProof 이관» row is open, refuses after it (the scene checks the row)
    expect(new Set(rows.map((r) => r.d5.set)).size).toBe(1);
  });
}
