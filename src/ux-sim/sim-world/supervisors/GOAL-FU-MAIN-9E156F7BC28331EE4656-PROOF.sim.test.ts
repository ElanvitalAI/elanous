import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('readiness repair proof passes on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-9e156-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-FU-MAIN-9E156F7BC28331EE4656-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, runs: receipt.runs.map(run => ({ verdicts: run.verdicts, firstDiff: run.firstDiff ?? null })) })
      .toEqual({ graphStatus: 'done', verdict: 'green', runs: [{ verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null }] });
    expect(receipt.scenes).toEqual(['GOAL-FU-MAIN-9E156F7BC28331EE4656-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
// source: src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C947683FDB33344D4E27-PROOF.sim.test.ts
}, 120_000);
