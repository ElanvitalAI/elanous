import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PROMISE-KEPT-PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-C1 passes through the shipped entry for seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), 'promise-pulse-c1-'));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors', seed, engine: 'both', only: 'PROMISE-KEPT-PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-C1',
        stateRoot: root, runId: `promise-pulse-c1-${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        `PROMISE-KEPT-PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-C1@graph:pass`,
        `PROMISE-KEPT-PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-C1@legacy:pass`,
      ]);
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 600_000);
