import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cfg-default-autocompact-r2-2.js';

test('CFG-DEFAULT-AUTOCOMPACT-R2-2 · seeds 1..5 green · defaults preserved · invalid policies rejected', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-cfg-compact-r2-2-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'config',
      scenarioId: 'CFG-DEFAULT-AUTOCOMPACT-R2-2',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['CFG-DEFAULT-AUTOCOMPACT-R2-2']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'cfg-default-autocompact-r2-2')?.data as {
      rows: Array<{ seed: number; enabled: boolean; partial: boolean; preserveFirstN: number; preserveLastN: number; triggerRatio: number }>;
    }).rows;
    expect(rows.map((r) => [r.seed, r.enabled, r.partial, r.preserveFirstN, r.preserveLastN, r.triggerRatio])).toEqual([
      [1, true, true, 1, 4, 0.85],
      [2, true, true, 1, 4, 0.85],
      [3, true, true, 1, 4, 0.85],
      [4, true, true, 1, 4, 0.85],
      [5, true, true, 1, 4, 0.85],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
