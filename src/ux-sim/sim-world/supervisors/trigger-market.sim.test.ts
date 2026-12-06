import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('market shocks meet the trigger goal through SimKit on five seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-market-trigger-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/trigger-market', seeds: [1, 2, 3, 4, 5],
      engine: 'both', isolate: 'inline', parent, publish: () => null, sourceHead: null,
      // This scene uses no sockets. Keep its lock and state in the test universe.
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.runs.filter(row => row.verdicts.legacy !== 'pass' || row.verdicts.graph !== 'pass')).toEqual([]);
    expect(result.receipt.scenes).toEqual(['TRIG-MARKET-SLOPE-RELATE']);
    expect(result.graphStatus, result.receipt.events.join('\n')).toBe('done');
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
