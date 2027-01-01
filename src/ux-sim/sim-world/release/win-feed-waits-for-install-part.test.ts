import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the release scene proves the Windows feed waits for the install part', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'win-feed-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'release', runId: 'win-feed-scene', only: 'WIN-FEED-WAITS-FOR-INSTALL-PART', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine }))).toEqual([{ verdict: 'pass', diffFirstLine: null }]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
