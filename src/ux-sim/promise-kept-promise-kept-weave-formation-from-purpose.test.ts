import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

for (const seed of [1, 2, 3]) test(`formation scene seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'formation-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed, engine: 'legacy', only: 'PROMISE-KEPT-PROMISE-KEPT-WEAVE-FORMATION-FROM-PURPOSE', stateRoot: root, runId: `formation-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
