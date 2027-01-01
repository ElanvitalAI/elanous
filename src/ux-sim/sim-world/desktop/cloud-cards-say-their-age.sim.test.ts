import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('cloud card age scene passes in both engines in a synthetic universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-card-age-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', seed: 1, engine: 'both', only: 'CLOUD-CARDS-SAY-THEIR-AGE', stateRoot: root, runId: 'cloud-card-age', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
