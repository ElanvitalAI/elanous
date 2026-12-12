import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('MAIL-READER-REGISTRY-ONE: 24h synthetic ledger — 0 rows at reader-less addresses · nothing lost · signals arrive (3 seeds)', async () => {
  const root = mkdtempSync(join(process.cwd(), '.mail-readers-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'legacy', only: 'MAIL-READER-REGISTRY-ONE', stateRoot: root, runId: `mail-readers-${seed}`, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
    }
    // the same seed again in the same state root (a new run id): KPIs do not mix with the first run
    const again = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'MAIL-READER-REGISTRY-ONE', stateRoot: root, runId: 'mail-readers-1-again', expectBaseFile: null, isolate: 'inline' });
    expect(again.scenarios.map(row => row.verdict)).toEqual(['pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300000);
