import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the third stale PR closure opens exactly one repair cell', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-stale-pr-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/AUTOPSY-PR-STALE-24H',
      seeds: [1], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.scenes).toEqual(['AUTOPSY-PR-STALE-24H']);
    expect(result.receipt.runs[0]?.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 60_000);
