import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { movedProof } from './GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF.js';

test('scene GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF passes on both engines', async () => {
  const only = 'GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'main-move-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only.toLowerCase() + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 1_800_000); // Source: the repair task allows the push hook 30 minutes to finish.

test('E1: reverting the move-aware refusal blames the repair diff again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-move-off-'));
  try {
    const off = await movedProof(root, true);
    expect([off.hooked, off.mutated, off.cleanStatus, off.delivered, off.moved.status]).toEqual([true, true, 0, true, 1]);
    expect(off.moved.blamesDiff).toBe(true);
    expect(off.moved.rebase).toBe(false);
    expect(off.moved.kind).toBe('repair-diff-refused');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 1_800_000); // Source: the repair task allows the push hook 30 minutes to finish.
