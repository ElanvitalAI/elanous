import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('IMMUNE-RX-LIFECYCLE-CLOSE: one prescription, one verified close', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-rx-close-'));
  try {
    const run = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-IMMUNE-RX-LIFECYCLE-CLOSE-PROOF',
      engine: 'graph', seed: 1, runId: 'immune-rx-close', stateRoot: root, isolate: 'inline', expectBaseFile: null });
    expect(run.scenarios).toHaveLength(1);
    expect(run.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass', diffFirstLine: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
