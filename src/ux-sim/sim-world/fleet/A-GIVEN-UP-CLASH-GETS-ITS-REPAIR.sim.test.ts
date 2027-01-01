import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet/A-GIVEN-UP-CLASH-GETS-ITS-REPAIR passes across two seeds', async () => {
  for (const seed of [1, 2]) {
    const stateRoot = mkdtempSync(join(tmpdir(), `given-up-s${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'fleet',
        seed,
        engine: 'both',
        only: 'A-GIVEN-UP-CLASH-GETS-ITS-REPAIR',
        stateRoot,
        runId: `given-up-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }
}, 120_000);
