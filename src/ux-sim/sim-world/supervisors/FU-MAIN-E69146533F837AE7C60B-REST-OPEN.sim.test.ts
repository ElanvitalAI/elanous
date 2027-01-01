import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios as original } from './GOAL-SMART-MERGE-SUCCESS-5PCT-PROOF.js';
import { simWorldScenarios as recovery } from './FU-MAIN-E69146533F837AE7C60B-REST-OPEN.js';

test('a failed or incomplete proof is not green', async () => {
  const saved = original[0]!;
  const ctx = { recorder: { event() {} } } as never;
  try {
    original[0] = { ...saved, run: async () => ({ ok: false, reason: 'broken', diff: 'proof failed' }) };
    expect(await recovery[0]!.run(ctx)).toEqual({ ok: false, reason: 'broken', diff: 'proof failed' });
    original[0] = { ...saved, run: async () => ({ ok: true }) };
    expect(await recovery[0]!.run(ctx)).toEqual({ ok: false, reason: 'smart-merge-paths-missing', diff: '[]' });
  } finally {
    original[0] = saved;
  }
});

test('registered recovery scene runs the shipped smart merge proof', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-e691-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-E69146533F837AE7C60B-REST-OPEN',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['FU-MAIN-E69146533F837AE7C60B-REST-OPEN']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/supervisors/GOAL-SMART-MERGE-SUCCESS-5PCT-PROOF.sim.test.ts
}, 60_000);
