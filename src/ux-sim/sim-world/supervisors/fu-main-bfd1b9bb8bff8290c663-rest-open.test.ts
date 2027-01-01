import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors runs the real waiting-turn CPU scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'supervisor-tui-wait-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'FU-MAIN-BFD1B9BB8BFF8290C663-REST-OPEN', stateRoot, runId: 'supervisor-tui-wait', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(scene => scene.verdict)).toEqual(['pass']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/hands/tui-waiting-turn-cpu.test.ts
}, 120_000);
