import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`COS overdue body lifecycle seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cos-body-rx-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'graph', only: 'GOAL-COS-BODY-RX-LIFECYCLE-PROOF', stateRoot, runId: `cos-rx-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason, row.diffFirstLine]))
      .toEqual([['GOAL-COS-BODY-RX-LIFECYCLE-PROOF', 'pass', null, null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 90_000);
