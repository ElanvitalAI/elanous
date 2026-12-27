import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-BROWSER-OFFICE-REMOTE-WIN-DOOR-PROOF.js';

test.each(simWorldScenarios.flatMap(s => [1, 2, 3].map(seed => [s.id, seed] as const)))('%s seed %i', async (only, seed) => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-browser-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'browser',
      seed,
      engine: 'both',
      only,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
      expectBaseFile: null,
    });
    expect(result.rows, JSON.stringify(result.rows)).toHaveLength(2);
    expect(result.rows.map((row) => row.verdict), JSON.stringify(result.rows)).toEqual(['pass', 'pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30000);
