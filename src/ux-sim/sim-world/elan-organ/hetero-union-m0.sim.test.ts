import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

// HETERO-M2-BODY-ADAPTER-6 acceptance contract.
const scenes = ['VERB-PLAIN-DIR', 'BODY-FALLBACK', 'VERB-PLAIN-DIR-REVIEW-REWORK', 'CHILD-WORK-GRAPH-TIMEOUT-PARTIAL'] as const;

test('hetero union M0 measures the base and all three injected edges', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'hetero-union-m0-'));
  try {
    const result = await runSimKit({
      ref: 'elan-organ/hetero-union-m0', seeds: [1], engine: 'both',
      isolate: 'inline', parent, publish: () => null, sourceHead: null,
      // All device events are in-process and the scenes never open a socket.
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect([...result.receipt.scenes].sort()).toEqual([...scenes].sort());
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.totals).toMatchObject({ runs: 4, pass: 4, failures: 0 });
    for (const run of result.receipt.runs) {
      expect(run.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
