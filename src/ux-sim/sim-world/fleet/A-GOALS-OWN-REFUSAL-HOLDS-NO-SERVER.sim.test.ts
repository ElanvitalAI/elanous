import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet/A-GOALS-OWN-REFUSAL-HOLDS-NO-SERVER passes across two seeds', async () => {
  for (const seed of [1, 2]) {
    const stateRoot = mkdtempSync(join(tmpdir(), `a-goals-own-refusal-s${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'fleet',
        seed,
        engine: 'both',
        only: 'A-GOALS-OWN-REFUSAL-HOLDS-NO-SERVER',
        stateRoot,
        runId: `a-goals-own-refusal-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }
}, 120_000);
