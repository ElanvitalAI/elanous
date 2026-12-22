import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const edge of ['restart', 'overload', 'tick-budget', 'lane-cap', 'cancel']) test(`DESK-LANE-CAP-LAND-FINISHER ${edge}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-cap-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', runId: edge,
      only: `GOAL-DESK-LANE-CAP-LAND-FINISHER-PROOF${edge === 'restart' ? '' : `-${edge}`}`, engine: 'both', seed: 1,
      packRoot: resolve(import.meta.dir, '../../worlds'), expectBaseFile: null,
      expectFile: resolve(import.meta.dir, '../../worlds/expect/supervisors/desk-lane-cap-land-finisher.json'), stateRoot: root, isolate: 'inline' });
    expect(result.counts.pass).toBe(2);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
