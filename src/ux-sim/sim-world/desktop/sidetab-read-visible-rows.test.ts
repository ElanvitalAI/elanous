import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('visible sidetab rows do not rescan the full manifest', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sidetab-visible-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', seed: 1, engine: 'legacy', only: 'SIDETAB-READ-VISIBLE-ROWS', stateRoot, runId: 'sidetab-visible', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
