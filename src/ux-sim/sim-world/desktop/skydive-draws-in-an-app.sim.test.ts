import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit desktop/SKYDIVE-DRAWS-IN-AN-APP: the hand draws what the AI chose, after one yes', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-draw-in-app-'));
  try {
    const result = await runSimKit({ ref: 'desktop/SKYDIVE-DRAWS-IN-AN-APP', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);
