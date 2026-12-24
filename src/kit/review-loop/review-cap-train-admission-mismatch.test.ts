import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayCap } from '../../ux-sim/sim-world/supervisors/REVIEW-CAP-TRAIN-ADMISSION-MISMATCH.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';

test('#46386 · merge carries PASS, open core can review, new file gets one delta', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-cap-train-'));
  try {
    expect(await replayCap(root, 46386)).toEqual({
      delegated: true, merge: true, open: true, delta: true, reviewed: true, refusal: null, admitted: true, spent: true,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('the supervisors shard runs through both sim engines', async () => {
  const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
  const only = 'REVIEW-CAP-TRAIN-ADMISSION-MISMATCH';
  const runDir = mkdtempSync(join(tmpdir(), 'cap-train-world-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 46386, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
