import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet/SCENE-ANSWER-PRODUCT-BECOMES-A-REPAIR passes across two seeds', async () => {
  for (const seed of [1, 2]) {
    const stateRoot = mkdtempSync(join(tmpdir(), `scene-answer-product-s${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'fleet',
        seed,
        engine: 'both',
        only: 'SCENE-ANSWER-PRODUCT-BECOMES-A-REPAIR',
        stateRoot,
        runId: `scene-answer-product-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }
}, 120_000);
