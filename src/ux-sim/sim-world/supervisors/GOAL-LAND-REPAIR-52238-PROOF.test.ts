import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit runs the PR 52238 repair and same-head landing proof', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-land-repair-52238-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-52238-PROOF',
      seeds: [1],
      engine: 'both',
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-52238-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 300_000);
