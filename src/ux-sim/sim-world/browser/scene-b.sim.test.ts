import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test.each(['browser/BROWSER-SCENE-B-SIM-GREEN', 'supervisors/GOAL-BROWSER-DEMO-FAKE-PORTAL-PACK-PROOF'])('%s Scene B: three rows, correction to r2, model-free replay and recovery edges', async ref => {
  const parent = mkdtempSync(join(tmpdir(), 'scene-b-'));
  try {
    const result = await runSimKit({
      ref, seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      parallel: 1, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    if (result.receipt.verdict !== "green") console.error(result.receipt.events);
    expect({ verdict: result.receipt.verdict, why: result.receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(result.receipt.scenes).toEqual([ref.split('/')[1]!]);
    expect(result.receipt.totals.metrics).toMatchObject({ successfulRows: 6, revision: 4, replayModelCalls: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
