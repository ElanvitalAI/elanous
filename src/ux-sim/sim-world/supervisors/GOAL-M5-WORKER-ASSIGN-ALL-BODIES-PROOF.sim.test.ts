import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene supervisors/GOAL-M5-WORKER-ASSIGN-ALL-BODIES-PROOF is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'worker-assign-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-M5-WORKER-ASSIGN-ALL-BODIES-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-M5-WORKER-ASSIGN-ALL-BODIES-PROOF']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
