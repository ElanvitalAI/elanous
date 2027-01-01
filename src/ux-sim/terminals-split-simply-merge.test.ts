import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

for (const id of ['TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1', 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1-REST-REMAINING']) {
  for (const seed of [1, 2]) {
    test(`${id} runs on seed ${seed}`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), 'split-merge-'));
      try {
        const result = await runSimWorlds({ worldId: 'desktop', only: id, seed, engine: 'legacy', runId: 'split-merge', stateRoot, expectBaseFile: null, isolate: 'inline' });
        expect(result.scenarios.length).toBeGreaterThan(0);
        for (const row of result.scenarios) expect([row.verdict, row.diffFirstLine]).toEqual(['pass', null]);
        expect(result.ok).toBe(true);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }, 240000);
  }
}
