import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene supervisors/GOAL-COEVO-MOTION-RECIPE-SHOOT-NEXT-PROOF is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'recipe-shoot-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-COEVO-MOTION-RECIPE-SHOOT-NEXT-PROOF', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-COEVO-MOTION-RECIPE-SHOOT-NEXT-PROOF']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
