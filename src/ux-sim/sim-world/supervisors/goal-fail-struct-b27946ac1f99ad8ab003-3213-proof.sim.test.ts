import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

// GOAL-FAIL-STRUCT-B27946AC1F99AD8AB003-3213-PROOF — cell FAIL-STRUCT-B27946AC1F99AD8AB003-3213 (x3 «held»).
// The scene itself carries C1 (shipped codeOf skips held → no code/remedy/escalation), E1 (the pre-repair
// skip line without 'held' re-mints the exact 'held' code the failure grew from) and U1 (landed/state-merged/
// state-closed skips and a genuine review-fail refusal unchanged — ratchet not weakened). This suite runs the
// whole scene on both engines against the shipped expect file, per the four-file scene rule.
test('scene GOAL-FAIL-STRUCT-B27946AC1F99AD8AB003-3213-PROOF passes on both engines', async () => {
  const only = 'GOAL-FAIL-STRUCT-B27946AC1F99AD8AB003-3213-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'held-3213-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', 'goal-fail-struct-b27946ac1f99ad8ab003-3213-proof.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);
