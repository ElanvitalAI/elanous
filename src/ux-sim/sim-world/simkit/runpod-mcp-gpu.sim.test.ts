import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('RUNPOD-MCP-GPU done-when through both SimKit engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'runpod-gpu-'));
  try {
    const result = await runSimKit({
      ref: 'simkit/runpod-mcp-gpu', seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null,
    });
    expect({ verdict: result.receipt.verdict, why: result.receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
