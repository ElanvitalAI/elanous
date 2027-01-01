import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('hand a text to another app on seeds 1 through 3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'hand-out-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'pwa', only: 'HAND-A-TEXT-TO-ANOTHER-APP', engine: 'legacy', seed, stateRoot, runId: `hand-out-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios[0], JSON.stringify(result.scenarios)).toMatchObject({ actual: 'pass', verdict: 'pass' });
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 90000);
