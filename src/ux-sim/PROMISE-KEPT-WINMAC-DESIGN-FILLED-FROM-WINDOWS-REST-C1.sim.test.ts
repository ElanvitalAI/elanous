import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'PROMISE-KEPT-WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-C1';

test('Windows design fill C1 is green for seeds 1..3 through the shipped entry point', async () => {
  const root = mkdtempSync(join(tmpdir(), 'promise-winmac-design-fill-c1-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'desktop', seed, engine: 'legacy', only: id, stateRoot: join(root, String(seed)), runId: `promise-winmac-design-fill-c1-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.actual, row.verdict])).toEqual([['pass', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
