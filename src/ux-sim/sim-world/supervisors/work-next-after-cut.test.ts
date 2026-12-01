// WORK-NEXT-AFTER-CUT sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml runs
// the same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-next-after-cut.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('WORK-NEXT-AFTER-CUT · seeds 1–5 green', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-work-next-after-cut-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'WORK-NEXT-AFTER-CUT', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['WORK-NEXT-AFTER-CUT']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'work-next-after-cut')?.data as {
    rows: Array<{ seed: number; board: string; next: string; readyNext: number; claimedAfterCut: number; titleAfterCut: string; mailCellAfterCut: string }>;
  }).rows;
  expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
  expect(rows.map((r) => `${r.board}>${r.next}`)).toEqual(['0.3.40>0.4.1', '0.4.9>0.4.10', '1.0.0>1.0.1', '0.3.99>0.3.100', '0.3.39>0.3.40']);
  for (const r of rows) {
    expect(r.claimedAfterCut).toBe(r.readyNext);
    expect(r.mailCellAfterCut).toBe(`WNAC-NXT-${r.seed}-READER`);
    expect(r.titleAfterCut).toContain(`WNAC-NXT-${r.seed}-READE`);
  }
}, 60_000);
