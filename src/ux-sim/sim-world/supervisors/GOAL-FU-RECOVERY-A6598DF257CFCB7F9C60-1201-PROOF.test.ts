import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-A6598DF257CFCB7F9C60-1201-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-A6598DF257CFCB7F9C60-1201-PROOF re-exports the landed failed-row scene', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-FU-RECOVERY-A6598DF257CFCB7F9C60-1201-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-a659-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-FU-RECOVERY-A6598DF257CFCB7F9C60-1201-PROOF',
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
