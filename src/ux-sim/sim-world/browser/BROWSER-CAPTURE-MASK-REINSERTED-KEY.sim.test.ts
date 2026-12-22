import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const scenes = [
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-prefix',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-nav',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-replace-text',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-after-success',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-expiry',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-pushstate',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-pushstate-return',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-retry-expiry',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-words-around',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-clean-failed',
  'BROWSER-CAPTURE-MASK-REINSERTED-KEY-edge-clean-then-write-failed',
] as const;

for (const scene of scenes) for (const seed of [1, 2]) {
  test(`capture mask reinserted key ${scene}: seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'capture-mask-reinserted-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'browser', seed, engine: 'graph', only: scene, runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
      });
      expect(result.rows.length).toBe(1);
      expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine })))
        .toEqual([{ verdict: 'pass', diff: null }]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
