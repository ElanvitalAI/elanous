import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('stale lock triage race scene is discovered and passes through the real door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-race-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-13BA60B4ECE610466FA0-REST-REMAINING',
      engine: 'graph', seed: 1, stateRoot: root, runId: 'steward-race', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['FU-MAIN-13BA60B4ECE610466FA0-REST-REMAINING', 'green', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
