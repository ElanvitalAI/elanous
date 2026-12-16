import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('outcome helper proof', async () => {
  const root = mkdtempSync(join(process.cwd(), '.outcome-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-SIM-OUTCOME-DIFF-HELPER-PROOF',
      seed: 1, engine: 'graph', expectBaseFile: null, stateRoot: root, runId: 'proof', isolate: 'inline' });
    expect(summary.scenarios).toHaveLength(1);
    expect(summary.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
