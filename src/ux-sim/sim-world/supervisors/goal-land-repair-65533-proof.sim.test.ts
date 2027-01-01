import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './goal-land-repair-65533-proof.js';

test('registered 65533 repair proof scene has a title and runs the real path', async () => {
  expect(simWorldScenarios[0]?.title).toBe('Device shortage daily notice and main failure attribution coexist in runTick');
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-65533-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-65533-PROOF',
      seeds: [1],
      isolate: 'inline',
      parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-65533-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: #65533
}, 120_000);
