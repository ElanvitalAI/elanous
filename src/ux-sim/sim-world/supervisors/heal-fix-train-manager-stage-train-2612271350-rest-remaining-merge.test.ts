import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('both train-manager replay entrances preserve both sides', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-manager-merge-'));
  try {
    for (const only of ['HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING', 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING-REST-C1']) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only, stateRoot: root, runId: only, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
