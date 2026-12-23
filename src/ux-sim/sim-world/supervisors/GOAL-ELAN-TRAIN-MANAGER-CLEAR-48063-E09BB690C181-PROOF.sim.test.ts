import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit runs supervisors/GOAL-ELAN-TRAIN-MANAGER-CLEAR-48063-E09BB690C181-PROOF through the registered pack', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'clear-48063-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-ELAN-TRAIN-MANAGER-CLEAR-48063-E09BB690C181-PROOF',
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['GOAL-ELAN-TRAIN-MANAGER-CLEAR-48063-E09BB690C181-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
