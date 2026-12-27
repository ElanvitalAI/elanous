import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GUARDIAN-HQ-MEMORY-SWAP-ORGAN: swap 94 reclaims one holder, under threshold acts 0, mshq stays measured', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-swap-organ-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: 'GUARDIAN-HQ-MEMORY-SWAP-ORGAN',
      stateRoot: root, runId: 'hq-swap-organ', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
