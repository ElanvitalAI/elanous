import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from './simkit/run.js';

test('land leverage proof passes for two seeds on both engines in sandboxed server runs', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-leverage-proof-'));
  try {
    // source: 내부 문서 `SIMKIT` — run two distinct seeded universes through the sandboxed SimKit runner.
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF',
      seeds: [1, 2],
      engine: 'both',
      parent,
      isolate: 'sandbox',
      publish: () => null,
      sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(receipt.runs.map(row => [row.seed, row.verdicts.legacy, row.verdicts.graph, row.firstDiff])).toEqual([
      [1, 'pass', 'pass', null],
      [2, 'pass', 'pass', null],
    ]);
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
// source: src/ux-sim/sim-world/supervisors/goal-land-repair-63638-proof.sim.test.ts — two seeded sandboxed SimKit runs.
}, 120_000);
