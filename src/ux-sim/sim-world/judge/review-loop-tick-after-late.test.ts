import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { reviewTickScene } from './review-loop-tick-after-late.js';

const repo = resolve(import.meta.dir, '../../../..');

test('judge scene passes on both engines with the production recipe', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'review-late-sim-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'judge', packRoot: join(repo, 'src/ux-sim/worlds'),
      only: 'REVIEW-TICK-STARTS-AFTER-LATE-RESULT', seed: 1, engine: 'both',
      expectFile: join(repo, 'src/ux-sim/worlds/expect/judge/review-loop-tick-after-late.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);

test('turning off start_next makes the same scene red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-late-red-'));
  try {
    expect(await reviewTickScene(root, false)).toBe('tick starts after wake 2: ["1"] (expected ["1","2"])');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15_000);
