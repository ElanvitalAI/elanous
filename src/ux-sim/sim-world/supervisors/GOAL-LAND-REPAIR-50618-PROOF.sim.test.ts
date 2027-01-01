import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-50618-PROOF.js';

test('supervisors/GOAL-LAND-REPAIR-50618-PROOF working seat-tab/cli/shell/browser panes past heartbeat_stale_min do not trigger Body hand-tab: stalled', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-LAND-REPAIR-50618-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-goal-land-repair-50618-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-LAND-REPAIR-50618-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
