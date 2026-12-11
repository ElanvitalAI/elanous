import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the fleet pregate collects verb outputs through a managed hand graph without ELS', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-fleet-hand-verb-'));
  try {
    const result = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both',
      only: 'HETERO-M1-VERB-ON-HAND-TAB-5', stateRoot: root, runId: 'fleet-hand-verb', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => ({ engine: row.engine, verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([
      { engine: 'legacy', verdict: 'pass', diff: null },
      { engine: 'graph', verdict: 'pass', diff: null },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
