import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('private scenes and companions leave the actual public export', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'scene-export-world-'));
  try {
    const summary = await runSimWorlds({ worldId: 'release', only: 'PRIVATE-SCENE-LEAVES-PUBLIC-COPY-BY-ITSELF', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null, runId: 'private-scene-export' });
    expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60000);
