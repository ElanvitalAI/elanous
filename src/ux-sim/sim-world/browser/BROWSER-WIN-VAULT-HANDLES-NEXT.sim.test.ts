import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './BROWSER-WIN-VAULT-HANDLES-NEXT.js';

test.each([1, 2])('Windows vault handles through desktop entry points (seed %i)', async (seed) => {
  const runDir = mkdtempSync(join(tmpdir(), 'windows-vault-next-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'browser',
      seed,
      engine: 'both',
      only: simWorldScenarios[0]!.id,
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
});
