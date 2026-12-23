import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('finished work is taken back whatever the health mark says', async () => {
  const root = mkdtempSync(join(process.cwd(), '.harvest-scene-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ worldId: 'fleet', seed, engine: 'legacy', only: 'GOAL-HARVEST-REGARDLESS-OF-HEALTH-PROOF', stateRoot: root, runId: `harvest-${seed}`, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
