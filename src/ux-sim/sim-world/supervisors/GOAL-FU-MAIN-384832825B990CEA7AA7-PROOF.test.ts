import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/GOAL-FU-MAIN-384832825B990CEA7AA7-PROOF runs the reported test and mutation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-384832-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph', only: 'GOAL-FU-MAIN-384832825B990CEA7AA7-PROOF', stateRoot, runId: 'fu-main-384832', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason, row.diffFirstLine]))
      .toEqual([['GOAL-FU-MAIN-384832825B990CEA7AA7-PROOF', 'pass', null, null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 90_000);
