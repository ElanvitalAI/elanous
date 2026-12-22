import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './bitwarden-vault.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'bw-vault-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'both', only: scene.id, runDir,
      packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect(result.rows.map((row) => ({ verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([
      { verdict: 'pass', diff: null }, { verdict: 'pass', diff: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
