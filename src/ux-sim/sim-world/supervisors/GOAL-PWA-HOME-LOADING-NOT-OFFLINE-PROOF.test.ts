// Run the actual Home component with a simulated clock and controlled daemon responses.
// The shared scenarios cover a 15-second first response, overlapping reads, and refusal.
import '../../../../apps/pwa/src/components/home/DesktopHome.loading.test';

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-PWA-HOME-LOADING-NOT-OFFLINE-PROOF.js';

test('supervisors/GOAL-PWA-HOME-LOADING-NOT-OFFLINE-PROOF keeps loading off the red line', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-PWA-HOME-LOADING-NOT-OFFLINE-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pwa-home-loading-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-PWA-HOME-LOADING-NOT-OFFLINE-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events).toEqual([{
      kind: 'home-reach',
      data: {
        waiting: 'Looking at what is going on…',
        landed: 'Elanous is running',
        refused: "Can't reach Elanous",
      },
    }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
