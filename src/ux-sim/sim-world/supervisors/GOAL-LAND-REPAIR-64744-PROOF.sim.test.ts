import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('pending site password survives separate processes through the registered proof', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-64744-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-64744-PROOF', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-64744-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: #64744
}, 120_000);

test('desktop restart scene runs through its registered pack', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'desktop-restart-64744-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'desktop/SITE-PASSWORD-CHANGED-IN-THE-APP-1-REST-OPEN', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['SITE-PASSWORD-CHANGED-IN-THE-APP-1-REST-OPEN']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: #64744
}, 120_000);
