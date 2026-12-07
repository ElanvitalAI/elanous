import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, type ScratchCleanupObservation } from './gate-remote-scratch-leak.js';

test('remote scratch cleanup preserves the exit result and other runs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-gate-scratch-'));
  try {
    const observations: ScratchCleanupObservation[] = [];
    const scenario = simWorldScenarios[0]!;
    const manifest = readFileSync(new URL('../../worlds/packs/land/gate-remote-scratch-leak.yaml', import.meta.url), 'utf8');
    expect(manifest).toContain(`id: ${scenario.id}`);
    const ctx = {
      world: 'land', scenarioId: scenario.id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: ScratchCleanupObservation) => {
        if (kind === 'scratch.cleanup') observations.push(data);
      } },
    } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(observations).toEqual([
      { requestedExit: 0, observedExit: 0, allocated: true, scratchRemains: false, neighborPreserved: true },
      { requestedExit: 3, observedExit: 3, allocated: true, scratchRemains: false, neighborPreserved: true },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 35_000);
