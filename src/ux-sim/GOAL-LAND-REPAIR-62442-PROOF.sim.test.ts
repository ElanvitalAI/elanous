import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('both compatibility contracts run in both sim engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62442-'));
  try {
    for (const only of ['HOST-LITERAL-COUNT-METRIC-REST-C1-REST-PREFLIGHT-COMPATIBILITY-REST-E1-REST-U1', 'GOAL-LAND-REPAIR-62442-PROOF']) {
      const result = await runSimWorlds({ stateRoot: root, runId: only, worldId: 'supervisors', only, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
