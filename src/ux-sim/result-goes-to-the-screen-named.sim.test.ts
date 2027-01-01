import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('screen transfer scene: seeds one through three', async () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-transfer-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'legacy', only: 'RESULT-GOES-TO-THE-SCREEN-NAMED', stateRoot: join(root, String(seed)), runId: `screen-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map((row) => [row.actual, row.verdict])).toEqual([['pass', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // not-policy: real graph startup; wait-reason: scene runs the real runner three times
