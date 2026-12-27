import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './world-sweep-liveness.js';

test('WORLD-SWEEP-LIVENESS-RESTORE passes the shipped automatic sweep contract', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-world-sweep-'));
  const scenario = simWorldScenarios[0]!;
  const config = { world: 'machine-infra' as const, engine: 'legacy' as const, seed: 1 };
  try {
    const recorder = createSimWorldRecorder({ ...config, dir: join(universeRoot, 'record'), scenario: scenario.id });
    expect(await scenario.run({ ...config, recorder, scenarioId: scenario.id, universeRoot,
      random: () => 0.5, device: id => { throw new Error(`Unexpected device ${id}`); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
