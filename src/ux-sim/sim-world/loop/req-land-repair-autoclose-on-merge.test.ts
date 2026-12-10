import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './req-land-repair-autoclose-on-merge.js';

test('REQ-LAND-REPAIR-AUTOCLOSE-ON-MERGE · seeds 1..3 · merged LAND-REPAIR-<PR> auto-closes and leaves 0 in loop over 24h', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-land-repair-autoclose-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'loop',
      scenarioId: 'REQ-LAND-REPAIR-AUTOCLOSE-ON-MERGE',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;

    expect(simWorldScenarios.map((s) => s.id)).toEqual(['REQ-LAND-REPAIR-AUTOCLOSE-ON-MERGE']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });

    const rows = (events.find((e) => e.kind === 'req-land-repair-autoclose-on-merge')?.data as {
      rows: Array<{ seed: number; autoClosed: number; mergedInLoop: number; closedEvents: number }>;
    }).rows;
    expect(rows.map((r) => [r.seed, r.autoClosed, r.mergedInLoop, r.closedEvents])).toEqual([
      [1, 5, 0, 5],
      [2, 5, 0, 5],
      [3, 5, 0, 5],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
