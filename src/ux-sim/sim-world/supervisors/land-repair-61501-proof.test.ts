import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('union report repair proof runs through the registered scene', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-repair-61501-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-61501-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n')).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);
