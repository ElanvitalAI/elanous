import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('hand commits build previews and failed branch builds retain the live version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'apps-build-on-push-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({
        worldId: 'nexus', only: 'APPS-BUILD-ON-PUSH', stateRoot: root,
        runId: `apps-build-on-push-${seed}`, seed, engine: 'legacy',
        expectBaseFile: null, isolate: 'inline',
      });
      expect(summary.scenarios.map(({ verdict, diffFirstLine }) => [verdict, diffFirstLine]),
        `seed ${seed}: expected one passing scene, observed ${JSON.stringify(summary.scenarios)}`)
        .toEqual([['pass', null]]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
