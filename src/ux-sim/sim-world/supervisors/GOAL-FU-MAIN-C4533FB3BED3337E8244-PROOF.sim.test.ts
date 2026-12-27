import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the recorded spawn overload is green and removal restores TS2769', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-c4533-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180000);
