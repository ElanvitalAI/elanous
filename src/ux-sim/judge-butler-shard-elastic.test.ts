import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'JUDGE-BUTLER-SHARD-ELASTIC';
test('judge shard cap and handover scene passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-shards-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ worldId: 'judge', seed, engine: 'both', only: id, stateRoot: root, runId: `shards-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
