import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet/SIX-WAYS-SEE-WHO-SAYS-WHAT through both engines at seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'six-ways-said-'));
    try {
      const result = await runSimWorlds({ worldId: 'fleet', seed, engine: 'both', only: 'SIX-WAYS-SEE-WHO-SAYS-WHAT', stateRoot, runId: `said-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(s => s.verdict), JSON.stringify(result.scenarios)).toEqual(['pass', 'pass']);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }
}, 120_000);
