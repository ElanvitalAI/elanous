import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PROMISE-KEPT-PUBLISH-ENDS-WITH-LINK-AND-QR passes for seeds 1..3 through the shipped board and deploy entries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'publish-ends-with-link-and-qr-promise-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'desktop',
        seed,
        engine: 'legacy',
        only: 'PROMISE-KEPT-PUBLISH-ENDS-WITH-LINK-AND-QR',
        stateRoot: root,
        runId: `publish-promise-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
