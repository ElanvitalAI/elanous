import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('main cleanup receipt proof runs in both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-cleanup-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both',
      only: 'GOAL-FU-MAIN-558EF15F568EEB4E6579-PROOF', stateRoot: root,
      runId: 'main-cleanup-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
