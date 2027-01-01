import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('OCR aggregate repair scene runs through both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'ocr-repair-64640-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64640-PROOF', engine: 'both',
      seed: 1, runId: 'land-repair-64640', stateRoot, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['GOAL-LAND-REPAIR-64640-PROOF', 'legacy', 'pass', null],
      ['GOAL-LAND-REPAIR-64640-PROOF', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
// source: #64640 — both engines each run the OCR timeout fallback twice.
}, 20000);
