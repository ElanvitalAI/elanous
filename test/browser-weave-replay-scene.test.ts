import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('browser weave replay masks password and one-time-code fields and does not act during repeated Play', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'browser-weave-scene-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'browser', only: 'BROWSER-WEAVE-PLAYS-ITS-RECORDING', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'BROWSER-WEAVE-PLAYS-ITS-RECORDING', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);
