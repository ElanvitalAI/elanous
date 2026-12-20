import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('relay mission continuation runs in the isolated supervisors world for three seeds', async () => {
  const root = mkdtempSync(join(process.cwd(), '.relay-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'legacy', only: 'GOAL-RELAY-MISSION-NO-COMMIT-NUDGE-PROOF', stateRoot: root, runId: `relay-${seed}`, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
