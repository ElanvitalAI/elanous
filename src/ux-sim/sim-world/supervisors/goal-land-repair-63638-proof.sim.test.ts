import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('queued cancellation scenes pass in a worker and preserve its depth', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'repair-63638-'));
  const depth = process.env.ELANOUS_SUBAGENT_DEPTH;
  const exitCode = process.exitCode;
  process.env.ELANOUS_SUBAGENT_DEPTH = '1';
  try {
    for (const ref of [
      'supervisors/GOAL-SHARED-RED-C5555BBE1B1F35322A0CD016-PROOF',
      'supervisors/GOAL-LAND-REPAIR-63638-PROOF',
    ]) {
      const { receipt } = await runSimKit({
        ref, seeds: [1, 2], engine: 'both', parent, isolate: 'sandbox',
        publish: () => null, sourceHead: null,
        isolationDeps: { lockParent: parent, portFree: async () => true },
      });
      expect(receipt.runs.map(row => [row.verdicts.legacy, row.verdicts.graph, row.firstDiff])).toEqual([
        ['pass', 'pass', null], ['pass', 'pass', null],
      ]);
      expect(receipt.verdict).toBe('green');
      expect(process.env.ELANOUS_SUBAGENT_DEPTH).toBe('1');
    }
  } finally {
    if (depth === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
    else process.env.ELANOUS_SUBAGENT_DEPTH = depth;
    rmSync(parent, { recursive: true, force: true });
    process.exitCode = exitCode ?? 0;
  }
}, 120000);
