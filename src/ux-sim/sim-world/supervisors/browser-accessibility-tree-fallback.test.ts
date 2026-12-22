import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-BROWSER-ACCESSIBILITY-TREE-FALLBACK-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-accessibility-'));
  try {
    // Repeated seeds exercise the same scene twice; no wall-clock verdicts.
    for (const seed of [7, 41, 97, 7, 41, 97]) {
      const result = await runSimWorldPackInProcess({
        world: 'supervisors', seed, engine: 'legacy', only: scene.id,
        runDir: join(root, String(seed)), packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/browser-accessibility-tree-fallback.json'), expectBaseFile: null,
      });
      expect(result.rows.length).toBe(1);
      expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([{ verdict: 'pass', diff: null }]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
