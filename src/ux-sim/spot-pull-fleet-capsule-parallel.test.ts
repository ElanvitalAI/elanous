import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from './simkit/run.js';

test('spot harvest scene isolates concurrent simulation seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'spot-pull-parallel-'));
  try {
    const { receipt } = await runSimKit({ ref: 'supervisors/SPOT-PULL-FLEET-CAPSULE', seeds: [1, 2, 3, 4, 5], engine: 'both', parent, parallel: 5, publish: () => null, sourceHead: null });
    expect(receipt.runs.map(({ status, verdicts, firstDiff }) => ({ status, verdicts, firstDiff }))).toEqual([
      { status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
      { status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
      { status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
      { status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
      { status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
    ]);
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
