import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('the judge makes no cell of a missing scene, and an old order still ends', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'scene-supply-'));
  try {
    const only = 'GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF';
    const result = await runSimWorlds({ worldId: 'supervisors', engine: 'graph', seed: 1, only,
      stateRoot, runId: 'scene-supply', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.scenario, r.verdict, r.diffFirstLine, r.observedReason])).toEqual([[only, 'pass', null, null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
