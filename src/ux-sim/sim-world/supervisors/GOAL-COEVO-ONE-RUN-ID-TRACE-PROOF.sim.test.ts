import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene supervisors/GOAL-COEVO-ONE-RUN-ID-TRACE-PROOF is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'run-trace-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-COEVO-ONE-RUN-ID-TRACE-PROOF', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-COEVO-ONE-RUN-ID-TRACE-PROOF', 'GOAL-COEVO-ONE-RUN-ID-TRACE-PROOF-INTERLEAVED', 'GOAL-COEVO-ONE-RUN-ID-TRACE-PROOF-MISSING']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
