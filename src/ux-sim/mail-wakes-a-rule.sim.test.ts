import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('mail scene is green on both engines for seeds 1 through 3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-wakes-'));
  try {
    for (const seed of [1, 2, 3]) { // not-policy: required independent scene seeds
      const result = await runSimWorlds({ stateRoot: join(root, String(seed)), runId: `mail-${seed}`, worldId: 'nexus', only: 'MAIL-WAKES-A-RULE', seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      if (!result.ok) throw new Error(`seed ${seed}: ${JSON.stringify(result.scenarios)}`);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // not-policy: allow both engines to finish all scene seeds
