import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('OP-SESSION-TOOL-LOSS passes through SimKit with four synthetic hours and one logged fault', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'op-tools-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'els/op-session-tool-loss', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['OP-SESSION-TOOL-LOSS']);
    expect(receipt.verdict, JSON.stringify(receipt)).toBe('green');
    expect(receipt.totals.metrics).toMatchObject({
      syntheticHours: 4, healthyTurns: 5, healthyLosses: 0, injectedLossWarnings: 1, recoveredTurns: 1,
    });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
