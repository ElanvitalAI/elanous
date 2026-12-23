import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-COS-INTAKE-LAND-INCIDENTS-PROOF: landing OP incident writes COS intake and audit reads steward-mail tick time (twice in same root)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-intake-land-proof-'));
  try {
    for (const runId of ['run-1', 'run-2']) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed: 1,
        engine: 'both',
        only: 'GOAL-COS-INTAKE-LAND-INCIDENTS-PROOF',
        stateRoot: root,
        runId,
        isolate: 'inline',
        expectBaseFile: null,
      });
      if (!result.ok) console.error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => row.verdict)).toEqual(['pass', 'pass']);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
