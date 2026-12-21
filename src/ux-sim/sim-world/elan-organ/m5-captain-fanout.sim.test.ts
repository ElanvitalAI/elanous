import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('M5 captain places five members, then recovers from partial loss', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm5-captain-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({
        worldId: 'elan-organ', only: 'M5-CAPTAIN-FANOUT-SMART-ROUTER', engine: 'graph',
        seed, runId: `fanout-${seed}`, stateRoot: root, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
