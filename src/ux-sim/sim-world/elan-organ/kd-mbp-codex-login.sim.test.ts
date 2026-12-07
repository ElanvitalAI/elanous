import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('KD-MBP-CODEX-LOGIN proves the Admin provider change in SimKit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kd-admin-codex-'));
  try {
    const result = await runSimWorlds({
      worldId: 'elan-organ', only: 'KD-MBP-CODEX-LOGIN', engine: 'both',
      seed: 1, runId: 'kd-admin-codex', stateRoot: root, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['KD-MBP-CODEX-LOGIN', 'legacy', 'pass', null],
      ['KD-MBP-CODEX-LOGIN', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
