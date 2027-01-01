import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('TERMINALS-SPLIT-SIMPLY-REST-C3 runs the real desktop terminal path', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-59566-proof-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'desktop', only: 'TERMINALS-SPLIT-SIMPLY-REST-C3', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({
      scenario: 'TERMINALS-SPLIT-SIMPLY-REST-C3', expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null,
    })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
