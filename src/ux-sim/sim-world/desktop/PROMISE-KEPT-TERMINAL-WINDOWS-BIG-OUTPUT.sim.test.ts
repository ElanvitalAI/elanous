import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PROMISE-KEPT-TERMINAL-WINDOWS-BIG-OUTPUT passes through the shipped terminal path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'terminal-big-output-promise-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'desktop', seed, engine: 'legacy', only: 'PROMISE-KEPT-TERMINAL-WINDOWS-BIG-OUTPUT',
        stateRoot: root, runId: `terminal-big-output-promise-${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
