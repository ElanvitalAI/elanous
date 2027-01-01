import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './goal-land-repair-65744-proof.js';

test('registered DSP repair scene has a title and runs the real path', async () => {
  expect(simWorldScenarios[0]?.title).toBe('DSP dispatch demand and placement result remain distinct');
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-65744-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-65744-PROOF', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-65744-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: #65744
}, 120_000);
