import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './readback-busy-hand-false-incident.js';

test('READBACK-BUSY-HAND-FALSE-INCIDENT · seeds 1..5 green · defer-until-turn-boundary · 0 incidents · E1 baseline', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-rb-busy-hold-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'READBACK-BUSY-HAND-FALSE-INCIDENT',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['READBACK-BUSY-HAND-FALSE-INCIDENT']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'readback-busy-hand-false-incident')?.data as {
      rows: Array<{ seed: number; heldMetCount: number; heldIncidents: number; foldedCount: number; crownEscalations24h: number; e1BaselineIncident: number }>;
    }).rows;
    expect(rows.map((r) => [r.seed, r.heldMetCount, r.heldIncidents, r.foldedCount, r.crownEscalations24h, r.e1BaselineIncident])).toEqual([
      [1, 2, 0, 1, 0, 1],
      [2, 2, 0, 1, 0, 1],
      [3, 2, 0, 1, 0, 1],
      [4, 2, 0, 1, 0, 1],
      [5, 2, 0, 1, 0, 1],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
