import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'PROMISE-KEPT-GRID-LANDS-WHAT-IT-MADE';

test('promise scene is green for seeds 1..3 on the shipped fleet entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'promise-grid-lands-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'fleet', seed, engine: 'legacy', only: id, stateRoot: join(root, String(seed)), runId: `promise-grid-lands-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.actual, row.verdict])).toEqual([['pass', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
