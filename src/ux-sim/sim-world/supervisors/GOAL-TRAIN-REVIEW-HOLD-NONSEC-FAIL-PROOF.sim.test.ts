import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { scenarioId } from './GOAL-TRAIN-REVIEW-HOLD-NONSEC-FAIL-PROOF.js';

test('non-security FAIL survives new-head landing, restart and concurrent reads until delta or waiver', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nonsec-review-hold-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph', only: scenarioId,
      stateRoot: root, runId: 'nonsec-hold', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
