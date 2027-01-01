import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './steps-one-call.js';

test('browser steps in one call passes the registered SimKit pack on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'steps-one-call-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'browser',
      seed: 1,
      engine: 'both',
      only: simWorldScenarios[0]!.id,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map((row) => row.verdict)).toEqual(['pass', 'pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
