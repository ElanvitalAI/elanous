import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet/GOAL-THAT-CANNOT-START-IS-NOT-SENT passes across two seeds', async () => {
  for (const seed of [1, 2]) {
    const stateRoot = mkdtempSync(join(tmpdir(), `goal-cannot-start-s${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'fleet',
        seed,
        engine: 'both',
        only: 'GOAL-THAT-CANNOT-START-IS-NOT-SENT',
        stateRoot,
        runId: `goal-cannot-start-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }
}, 120_000);
