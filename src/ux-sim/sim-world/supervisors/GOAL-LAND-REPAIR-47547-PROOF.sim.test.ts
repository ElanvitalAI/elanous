// GOAL-LAND-REPAIR-47547-PROOF — the same-head green receipt: the landing pack row for PR #47547's repaired head
// runs land/SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE (guardian scenario · anchor checks · real refresh entrypoint) green
// on both engines at this HEAD.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

setDefaultTimeout(240_000);

test('the landing tick admits the repaired head with a green same-head receipt', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-47547-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-LAND-REPAIR-47547-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-47547-PROOF.json'),
      expectBaseFile: null,
      runDir,
    });

    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
