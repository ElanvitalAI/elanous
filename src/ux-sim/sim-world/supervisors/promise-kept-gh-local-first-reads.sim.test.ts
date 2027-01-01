import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`PROMISE-KEPT-GH-LOCAL-FIRST-READS seed ${seed} passes in both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), `gh-local-first-reads-${seed}-`));
    try {
      const result = await runSimWorlds({
        stateRoot: root,
        runId: `gh-local-first-reads-${seed}`,
        worldId: 'supervisors',
        only: 'PROMISE-KEPT-GH-LOCAL-FIRST-READS',
        seed,
        engine: 'both',
        isolate: 'inline',
        expectBaseFile: null,
      });
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);
}
