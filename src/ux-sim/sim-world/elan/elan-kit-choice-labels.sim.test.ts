import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ELAN-KIT-CHOICE-LABELS: the kit decision is actionable on the Work board', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'kit-choice-labels-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'elan', seed: 1, engine: 'both', only: 'ELAN-KIT-CHOICE-LABELS',
      stateRoot, runId: 'kit-choice-labels', expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
